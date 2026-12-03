/* ------------------------------------------------------------------ *
 * 销售部：把一间办公室里过期的东西收掉（座位 + 线索）
 *
 *   座位：seatExpired 说 idle / offline → sales_stand(uid, 原因)
 *   线索：sweepLead 说该放回池 → 写 patch + 记一条事件（expired_*）
 *
 * sales 函数每次 room / claim / leader 先跑一遍；Task 4 的定时任务也用它。
 *
 * 两个人同时轮询会同时跑这一段：线索的 update 带着旧的 state / result /
 * holder / result_at / claimed_at 做条件，只有一个真改到行，事件也只有
 * 那一个记；持有人在读和写之间刚报过结果的，也改不到。
 *
 * 还有库里的行（snake_case、时间是 timestamptz 字符串）和 sales.ts 的
 * Lead（camelCase、毫秒）之间怎么换，也住在这里。
 * ------------------------------------------------------------------ */

import type { Admin } from './admin.ts'
import { type Lead, seatExpired, sweepLead } from './sales.ts'

export type LeadRow = {
  id: string
  office_id: string
  state: Lead['state']
  holder: string | null
  assigned: boolean
  result: Lead['result']
  claimed_at: string | null
  result_at: string | null
  follow_on: string | null
  appt_at: string | null
  not_interested: number
  last_touch: string
  [k: string]: unknown
}

export const ms = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const t = typeof v === 'number' ? v : Date.parse(String(v))
  return Number.isFinite(t) ? t : null
}

const iso = (v: number | null): string | null => (v === null ? null : new Date(v).toISOString())

export function rowToLead(r: LeadRow): Lead {
  return {
    state: r.state,
    holder: r.holder ?? null,
    assigned: !!r.assigned,
    result: r.result ?? null,
    claimedAt: ms(r.claimed_at),
    resultAt: ms(r.result_at),
    followOn: r.follow_on ? String(r.follow_on).slice(0, 10) : null,
    apptAt: ms(r.appt_at),
    notInterested: Number(r.not_interested ?? 0),
    lastTouch: ms(r.last_touch) ?? 0,
  }
}

/**
 * Lead 的 patch → 库里的列。回到池里的一律清掉 alerted_at：
 * 每在池里待一次都可以提醒一次。
 */
export function patchToRow(p: Partial<Lead>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if ('state' in p) out.state = p.state
  if ('holder' in p) out.holder = p.holder
  if ('assigned' in p) out.assigned = p.assigned
  if ('result' in p) out.result = p.result
  if ('claimedAt' in p) out.claimed_at = iso(p.claimedAt ?? null)
  if ('resultAt' in p) out.result_at = iso(p.resultAt ?? null)
  if ('followOn' in p) out.follow_on = p.followOn
  if ('apptAt' in p) out.appt_at = iso(p.apptAt ?? null)
  if ('notInterested' in p) out.not_interested = p.notInterested
  if ('lastTouch' in p) out.last_touch = iso(p.lastTouch ?? null)
  if (p.state === 'pool') {
    out.alerted_at = null
    /* 进池子的那一刻：池子里的「等了多久」从这里算 */
    if ('lastTouch' in p) out.pooled_at = iso(p.lastTouch ?? null)
  }
  return out
}

/**
 * known.ownerUid：调用方已经读过这间办公室的组长是谁，就传进来，省一趟查询。
 *
 * 三样东西（座位、组长、held 的线索）同时读：sales_stand 只动座位和出勤，
 * 不碰线索，所以先读线索再收座位，结果和一样一样读完全相同 ——
 * 只是从三趟来回变成一趟（room 每 10 秒跑一次，每趟都要几十毫秒）。
 */
export async function sweepOffice(
  admin: Admin,
  officeId: string,
  now: number,
  known: { ownerUid?: string | null } = {},
): Promise<void> {
  const [seatsRes, officeRes, heldRes] = await Promise.all([
    admin.from('sales_seats').select('uid, last_seen, last_active, call_until').eq('office_id', officeId),
    known.ownerUid !== undefined
      ? Promise.resolve({ data: { owner_uid: known.ownerUid }, error: null })
      : admin.from('offices').select('owner_uid').eq('id', officeId).maybeSingle(),
    /* 线索：只有 held 的会过期 */
    admin.from('sales_leads').select('*').eq('office_id', officeId).eq('state', 'held').eq('purged', false),
  ])
  if (seatsRes.error) throw new Error(`读座位失败：${seatsRes.error.message}`)
  if (officeRes.error) throw new Error(`读办公室失败：${officeRes.error.message}`)
  if (heldRes.error) throw new Error(`读线索失败：${heldRes.error.message}`)

  /* 座位 */
  for (const s of (seatsRes.data ?? []) as { uid: string; last_seen: string; last_active: string; call_until?: string | null }[]) {
    const why = seatExpired(
      { lastSeen: ms(s.last_seen) ?? 0, lastActive: ms(s.last_active) ?? 0, callUntil: ms(s.call_until) },
      now,
    )
    if (!why) continue
    const { error } = await admin.rpc('sales_stand', { p_uid: s.uid, p_reason: why })
    if (error) throw new Error(`sales_stand 失败：${error.message}`)
  }

  /* 组长自己手上的线索不按「2 小时没报结果」收（sweepLead 的 leaderUid） */
  const leaderUid = ((officeRes.data as { owner_uid?: string | null } | null)?.owner_uid ?? null) as string | null

  for (const r of (heldRes.data ?? []) as LeadRow[]) {
    const old = rowToLead(r)
    const hit = sweepLead(old, now, { leaderUid })
    if (!hit) continue
    let q = admin
      .from('sales_leads')
      .update(patchToRow({ ...hit.patch, lastTouch: now }))
      .eq('id', r.id)
      .eq('state', 'held')
    q = old.result === null ? q.is('result', null) : q.eq('result', old.result)
    q = old.holder === null ? q.is('holder', null) : q.eq('holder', old.holder)
    /*
     * 还要对上读到的那一刻的时间：持有人刚好在这之间又报了一次 FOLLOWUP
     * （result 一样、result_at 新了），这一下就改不到，不会把刚续上的放回池
     */
    q = r.result_at == null ? q.is('result_at', null) : q.eq('result_at', r.result_at)
    q = r.claimed_at == null ? q.is('claimed_at', null) : q.eq('claimed_at', r.claimed_at)
    const { data: changed, error } = await q.select('id')
    if (error) throw new Error(`放回池失败：${error.message}`)
    if (!changed || (changed as unknown[]).length === 0) continue
    const { error: eErr } = await admin
      .from('sales_events')
      .insert({ office_id: officeId, lead_id: r.id, uid: old.holder, kind: hit.event, result: old.result })
    if (eErr) throw new Error(`记事件失败：${eErr.message}`)
  }
}
