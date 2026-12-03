/* ------------------------------------------------------------------ *
 * 销售部（agents 和组长）
 *
 * 地产 agent 用组长给的码加入组长的办公室，坐 6 个座位中的一个，从池子里
 * 认领客户线索（lead）、报结果；组长看得到全部。客户端碰不到 036 的任何
 * 一张表，全部读写都走这里。
 *
 *   POST /sales   Authorization: Bearer <用户的登录令牌>
 *   body { action, ... }   → 200 结果 | 4xx { error: <短代码> } | 500 { error: 'server' }
 *
 * Agent：
 *   offices                          → { offices: { id, name, role }[] }   自己当组长的排第一
 *   join    { code, displayName }    → { officeId }   404 bad-code / 400 need-name
 *   room    { officeId, active }     → { seats, mySeat, pool, mine, reminders, scene, legacyFull }
 *                                      先收过期的座位和线索；坐着才看得到池子和名字号码，
 *                                      露出号码记 sales_phone_views（同一人同一条每小时最多一行）。
 *                                      没坐着也看得到自己手上的线索（只有项目和结果，没名字号码）
 *   sit     { officeId, seat }       → { ok }   409 taken；组长 403 leader-no-seat
 *   stand                            → { ok }
 *   call    { officeId, leadId }     → { ok, callUntil }   点了号码要打电话：座位保留 45 分钟
 *                                      （没心跳也不收）；403 not-seated / not-holder。
 *                                      回来碰一下屏幕（room active: true）就清掉
 *   claim   { leadId }               → { ok }   403 not-seated / leader-no-seat / 409 taken / full
 *   result  { leadId, result, note?, followOn?, apptAt? } → { ok }   400 规则的错
 *                                      持有人才能报（没坐着也行：站起来之后还能把手上的报完）
 *   release { leadId }               → { ok }   持有人（坐不坐都行）或组长
 *
 *   sit / stand / claim / result / release 带 { withRoom: true, officeId } 的话，
 *   成功时回 { ok, room }：room 和单独叫 room（active: true）一样，App 省一趟来回。
 *
 * 组长（offices.owner_uid 是自己，不然 403 not-leader）：
 *   leader  { officeId }  → { leads, seats, members, views, counts, scene, legacyFull, code: null }
 *           leads：池里和手上的全部 + 垃圾桶里最近的 BIN_SHOWN 条（一页一页读完，不止 1000 行）
 *           counts：{ [uid]: { took, logged } } 坐着的人今天（马来西亚日期）拿了几个、记了几个
 *   assign  { leadId, uid }   restore { leadId }   add { name, phone, project }
 *   code    → { code }（只回这一次，库里只存哈希）
 *   remove  { uid } → { ok, code }   顺手换加入码（新码只回这一次），被移出的人旧码进不来
 *
 * 不是成员（或被移出）的人碰办公室：403 not-member。
 * 名字和号码在库里是密文（_shared/seal.ts），钥匙是 SALES_KEY；
 * 没设（或短于 32 字符）每一下都 500，原因只进日志。
 *
 * -------------------------------------------------------------------
 * 部署：supabase functions deploy sales          （网关验 JWT，保持默认）
 *       supabase secrets set SALES_KEY=<32+ 个随机字符>   设了别再换
 * ------------------------------------------------------------------ */

import { callerUid, CORS, describe, getAdmin, json, type Admin } from '../_shared/admin.ts'
import { hashKey } from '../_shared/office.ts'
import {
  applyResult,
  CALL_MS,
  dueReminder,
  MAX_HELD,
  mytDate,
  normalizePhone,
  releasePatch,
  type Result,
  SEATS,
} from '../_shared/sales.ts'
import { phoneHash, seal } from '../_shared/seal.ts'
import { ms, patchToRow, rowToLead, sweepOffice, type LeadRow } from '../_shared/salesSweep.ts'
import {
  check,
  Fail,
  fail,
  isUuid,
  iso,
  leadById,
  memberOf,
  membersOf,
  nameMap,
  officeById,
  type MemberRow,
  type OfficeRow,
  open,
  ownedOffice,
  readAll,
  requireMember,
  requireMemberOffice,
  roleIn,
  seatList,
  seatOf,
  seatsIn,
} from '../_shared/salesDb.ts'

/* ------------------------------------------------------------------ *
 * 小零件
 * ------------------------------------------------------------------ */

type Ctx = { admin: Admin; uid: string; key: string; now: number; body: Record<string, unknown> }

const RESULTS: Result[] = ['npu', 'followup', 'appt', 'not_interested', 'others']
const MAX_NOTE = 500
const MAX_NAME = 40
const MAX_TEXT = 100
/** 加入码：8 位，大写字母和数字，没有 0 O 1 I */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
/** 同一个人看同一条号码，每小时最多记一行（room 每 10 秒轮询一次） */
const VIEW_EVERY_MS = 3600_000
/** 组长那一屏：垃圾桶里只带最近这么多条 */
const BIN_SHOWN = 200
const MYT = 8 * 3600_000

function officeIdOf(body: Record<string, unknown>): string {
  const v = body.officeId
  if (typeof v !== 'string' || !v || v.length > 64) fail(400, 'bad-office')
  return v as string
}

function leadIdOf(body: Record<string, unknown>): string {
  if (!isUuid(body.leadId)) fail(400, 'bad-lead')
  return body.leadId as string
}

function newCode(): string {
  let out = ''
  while (out.length < 8) {
    /* 256 = 8 × 32，直接取模没有偏差 */
    for (const b of crypto.getRandomValues(new Uint8Array(8))) {
      if (out.length < 8) out += CODE_CHARS[b % CODE_CHARS.length]
    }
  }
  return out
}

async function requireLeader(c: Ctx): Promise<OfficeRow> {
  const office = await ownedOffice(c.admin, c.uid)
  if (!office) fail(403, 'not-leader')
  return office!
}

async function event(
  c: Ctx,
  officeId: string,
  leadId: string | null,
  uid: string | null,
  kind: string,
  extra: { result?: string | null; note?: string | null } = {},
) {
  check(
    await c.admin.from('sales_events').insert({
      office_id: officeId,
      lead_id: leadId,
      uid,
      kind,
      result: extra.result ?? null,
      note: extra.note ?? null,
      at: iso(c.now),
    }),
    '记事件失败',
  )
}

/**
 * 有条件地改一条 held 的线索：只有它还是 held、还在 holder 手上才改。
 * 返回是不是真改到了（两个人同时点，只有一个改到）
 */
async function updateHeld(c: Ctx, id: string, holder: string, patch: Record<string, unknown>) {
  const rows = check(
    await c.admin.from('sales_leads').update(patch).eq('id', id).eq('state', 'held').eq('holder', holder).select('id'),
    '改线索失败',
  ) as unknown[] | null
  return (rows ?? []).length > 0
}

/* ------------------------------------------------------------------ *
 * Agent
 * ------------------------------------------------------------------ */

async function offices(c: Ctx) {
  const out: { id: string; name: string; role: 'leader' | 'agent' }[] = []
  const own = await ownedOffice(c.admin, c.uid)
  if (own) out.push({ id: own.id, name: own.name ?? '', role: 'leader' })
  const mine = ((check(
    await c.admin.from('office_members').select('office_id, removed_at').eq('uid', c.uid),
    '读成员失败',
  ) ?? []) as MemberRow[]).filter((m) => !m.removed_at && m.office_id !== own?.id)
  if (mine.length > 0) {
    const rows = (check(
      await c.admin.from('offices').select('id, name').in('id', mine.map((m) => m.office_id)),
      '读办公室失败',
    ) ?? []) as { id: string; name: string | null }[]
    for (const r of rows) out.push({ id: r.id, name: r.name ?? '', role: 'agent' })
  }
  return { offices: out }
}

async function join(c: Ctx) {
  const name = typeof c.body.displayName === 'string' ? c.body.displayName.trim() : ''
  if (!name || name.length > MAX_NAME) fail(400, 'need-name')
  const code = typeof c.body.code === 'string' ? c.body.code.trim().toUpperCase() : ''
  if (!code || code.length > 32) fail(404, 'bad-code')
  const hit = check(
    await c.admin.from('office_join_codes').select('office_id').eq('code_hash', await hashKey(code)).maybeSingle(),
    '读加入码失败',
  ) as { office_id: string } | null
  if (!hit) fail(404, 'bad-code')
  const officeId = hit!.office_id

  const had = check(
    await c.admin.from('office_members').select('uid').eq('office_id', officeId).eq('uid', c.uid).maybeSingle(),
    '读成员失败',
  )
  const patch = { display_name: name, removed_at: null }
  if (had) {
    check(await c.admin.from('office_members').update(patch).eq('office_id', officeId).eq('uid', c.uid), '改成员失败')
  } else {
    const { error } = await c.admin
      .from('office_members')
      .insert({ office_id: officeId, uid: c.uid, ...patch, joined_at: iso(c.now) })
    /* 同一个人同时点了两下：主键撞上，当作已经加入，再改一次名字 */
    if (error && (error as { code?: string }).code === '23505') {
      check(await c.admin.from('office_members').update(patch).eq('office_id', officeId).eq('uid', c.uid), '改成员失败')
    } else if (error) throw new Error(`加成员失败：${error.message}`)
  }
  console.log('加入办公室:', c.uid, officeId)
  return { officeId }
}

/*
 * room 每 10 秒轮询一次，每个人都在跑：它慢，整个销售部就卡。
 * 所以能同时读的都同时读（之前一样一样读，十几趟来回，测下来要 1–2 秒）：
 *   1. 我是不是成员 + 办公室那一行（一趟）
 *   2. 收过期的座位和线索（一趟读；真有过期的才多写几下）
 *   3. 座位、成员名字、池子、我手上的（一趟）
 *   4. 更新我的心跳 + 查这一小时看过哪些号码（一趟），要记的话再写一下
 * 收过期一定在 3 之前：池子和手上的要是收完之后的样子。
 */
async function room(c: Ctx) {
  const officeId = officeIdOf(c.body)
  const { office } = await requireMemberOffice(c.admin, officeId, c.uid)
  await sweepOffice(c.admin, officeId, c.now, { ownerUid: office.owner_uid })

  const [seats, members, poolRows, heldRows] = await Promise.all([
    seatsIn(c.admin, officeId),
    membersOf(c.admin, officeId),
    /* 池子先一起读：没坐着就丢掉不回（比先等座位再读省一趟） */
    c.admin
      .from('sales_leads')
      .select('id, project, received_at, pooled_at')
      .eq('office_id', officeId)
      .eq('state', 'pool')
      .eq('purged', false)
      .then((r) => check(r, '读池子失败')),
    c.admin
      .from('sales_leads')
      .select('*')
      .eq('office_id', officeId)
      .eq('holder', c.uid)
      .eq('state', 'held')
      .eq('purged', false)
      .then((r) => check(r, '读线索失败')),
  ])
  const me = seats.find((s) => s.uid === c.uid) ?? null
  const names = nameMap(members)

  let pool: { id: string; project: string; ageMin: number }[] = []
  if (me) {
    const rows = (poolRows ?? []) as { id: string; project: string; received_at: string; pooled_at?: string | null }[]
    /* 等了多久：从最近一次进池子算（放回池的不会一回来就显示等了好几天） */
    pool = rows
      .map((r) => ({ r, t: ms(r.pooled_at) ?? ms(r.received_at) ?? c.now }))
      .sort((a, b) => a.t - b.t)
      .map(({ r, t }) => ({ id: r.id, project: r.project ?? '', ageMin: Math.max(0, Math.floor((c.now - t) / 60_000)) }))
  }

  const held = ((heldRows ?? []) as LeadRow[]).sort((a, b) => (ms(a.claimed_at) ?? 0) - (ms(b.claimed_at) ?? 0))

  /*
   * 心跳和下面查看号码记录同时跑。出错先接住、最后再抛：
   * 一个先失败、还没人 await 的 promise 会变成「没人处理的拒绝」。
   */
  let heartbeatError: unknown = null
  let heartbeat: Promise<void> = Promise.resolve()
  if (me) {
    const patch: Record<string, string | null> = { last_seen: iso(c.now) }
    /* 碰过屏幕 = 人回来了：打电话保留的座位回到平常的规则 */
    if (c.body.active === true) {
      patch.last_active = iso(c.now)
      patch.call_until = null
    }
    heartbeat = Promise.resolve(
      c.admin
        .from('sales_seats')
        .update(patch)
        .eq('uid', c.uid)
        .eq('office_id', officeId)
        .then((r) => void check(r, '改座位失败')),
    ).catch((e) => {
      heartbeatError = e
    })
  }

  const mine: Record<string, unknown>[] = []
  const views: Record<string, unknown>[] = []
  const reminders: { leadId: string; kind: 'followup' | 'appt'; at: string | number }[] = []
  for (const r of held) {
    const l = rowToLead(r)
    const item: Record<string, unknown> = {
      id: r.id,
      project: r.project ?? '',
      result: l.result,
      followOn: l.followOn,
      apptAt: l.apptAt,
    }
    if (me) {
      item.name = (await open(r.name_enc, c.key)) ?? ''
      const phone = await open(r.phone_enc, c.key)
      if (phone) {
        item.phone = phone
        views.push({ office_id: officeId, lead_id: r.id, uid: c.uid, at: iso(c.now) })
      }
    }
    mine.push(item)
    const due = dueReminder(l, c.now)
    if (due === 'followup') reminders.push({ leadId: r.id, kind: 'followup', at: l.followOn as string })
    if (due === 'appt') reminders.push({ leadId: r.id, kind: 'appt', at: l.apptAt as number })
  }
  if (views.length > 0) {
    /* 这一小时里已经记过的不再记：轮询每 10 秒一次，不然一个人一天能记几千行 */
    const recent = new Set(
      ((check(
        await c.admin
          .from('sales_phone_views')
          .select('lead_id')
          .eq('office_id', officeId)
          .eq('uid', c.uid)
          .in('lead_id', views.map((v) => v.lead_id as string))
          .gte('at', iso(c.now - VIEW_EVERY_MS)),
        '读看号码记录失败',
      ) ?? []) as { lead_id: string }[]).map((v) => v.lead_id),
    )
    const fresh = views.filter((v) => !recent.has(v.lead_id as string))
    if (fresh.length > 0) check(await c.admin.from('sales_phone_views').insert(fresh), '记看号码失败')
  }

  await heartbeat
  if (heartbeatError) throw heartbeatError

  return {
    seats: seatList(seats, names).map((s) => ({ seat: s.seat, name: s.name, me: s.uid === c.uid })),
    mySeat: me ? Number(me.seat) : null,
    pool,
    mine,
    reminders,
    scene: (office?.scene_state ?? null) as object | null,
    legacyFull: office?.legacy_full === true,
  }
}

async function sit(c: Ctx) {
  const officeId = officeIdOf(c.body)
  const seat = c.body.seat
  if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 1 || seat > SEATS) fail(400, 'bad-seat')
  /* 组长不坐、不认领：他那一屏（leader）什么都看得到 */
  if ((await requireMember(c.admin, officeId, c.uid)) === 'leader') fail(403, 'leader-no-seat')
  const cur = await seatOf(c.admin, c.uid)
  /* 已经坐在这里：不动，出勤不多记一段 */
  if (cur && cur.office_id === officeId && Number(cur.seat) === seat) return { ok: true }
  const res = check(
    await c.admin.rpc('sales_sit', { p_uid: c.uid, p_office: officeId, p_seat: seat }),
    'sales_sit 失败',
  )
  if (res === 'taken') fail(409, 'taken')
  if (res !== 'ok') throw new Error(`sales_sit 回了没见过的：${String(res)}`)
  return { ok: true }
}

/**
 * 点了号码要打电话：座位保留 CALL_MS（App 去了后台，没有心跳也不收）。
 * 只有坐在这间、手上拿着这条的人可以。回到 App 碰一下屏幕（room active）就清掉。
 */
async function call(c: Ctx) {
  const officeId = officeIdOf(c.body)
  const leadId = leadIdOf(c.body)
  const [seat, lead] = await Promise.all([seatOf(c.admin, c.uid), leadById(c.admin, leadId)])
  if (!seat || seat.office_id !== officeId) fail(403, 'not-seated')
  if (!lead || lead.office_id !== officeId || lead.state !== 'held' || lead.holder !== c.uid) fail(403, 'not-holder')
  const until = c.now + CALL_MS
  check(
    await c.admin
      .from('sales_seats')
      .update({ call_until: iso(until), last_seen: iso(c.now), last_active: iso(c.now) })
      .eq('uid', c.uid)
      .eq('office_id', officeId),
    '改座位失败',
  )
  return { ok: true, callUntil: until }
}

async function stand(c: Ctx) {
  check(await c.admin.rpc('sales_stand', { p_uid: c.uid, p_reason: 'stand' }), 'sales_stand 失败')
  return { ok: true }
}

async function claim(c: Ctx) {
  const leadId = leadIdOf(c.body)
  /* 线索和我的座位同时读（一趟来回） */
  const [target, seat] = await Promise.all([leadById(c.admin, leadId), seatOf(c.admin, c.uid)])
  /* 组长不认领自己办公室的线索（没坐着也先给这个错，说清楚为什么） */
  const targetInfo = target ? await memberOf(c.admin, target.office_id, c.uid) : null
  if (targetInfo?.role === 'leader') fail(403, 'leader-no-seat')
  if (!seat) fail(403, 'not-seated')
  const officeId = seat!.office_id
  /* 线索就在我坐的这间：上面已经问过我是什么，不再问一次 */
  const info =
    targetInfo && target!.office_id === officeId ? targetInfo : await memberOf(c.admin, officeId, c.uid)
  if (!info.role || !info.office) fail(403, 'not-member')
  if (info.role === 'leader') fail(403, 'leader-no-seat')
  await sweepOffice(c.admin, officeId, c.now, { ownerUid: info.office!.owner_uid })
  const res = check(
    await c.admin.rpc('sales_claim', { p_uid: c.uid, p_office: officeId, p_lead: leadId, p_max: MAX_HELD }),
    'sales_claim 失败',
  )
  if (res === 'full' || res === 'taken') fail(409, res as string)
  if (res !== 'ok') throw new Error(`sales_claim 回了没见过的：${String(res)}`)
  return { ok: true }
}

async function result(c: Ctx) {
  const leadId = leadIdOf(c.body)
  const r = c.body.result
  if (typeof r !== 'string' || !(RESULTS as string[]).includes(r)) fail(400, 'bad-result')
  const { note, followOn, apptAt } = c.body
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > MAX_NOTE)) {
    fail(400, 'bad-note')
  }
  if (followOn !== undefined && followOn !== null && (typeof followOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(followOn))) {
    fail(400, 'need-date')
  }
  if (
    apptAt !== undefined &&
    apptAt !== null &&
    (typeof apptAt !== 'number' || !Number.isFinite(apptAt) || apptAt <= c.now)
  ) {
    fail(400, 'need-time')
  }

  const lead = await leadById(c.admin, leadId)
  if (!lead) fail(404, 'no-lead')
  /* 持有人没坐着也能报（老板定的）：站起来、或者组长自己分配给自己的 */
  await requireMember(c.admin, lead!.office_id, c.uid)
  if (lead!.state !== 'held' || lead!.holder !== c.uid) fail(403, 'not-holder')

  const out = applyResult(
    rowToLead(lead!),
    r as Result,
    {
      note: typeof note === 'string' ? note : undefined,
      followOn: typeof followOn === 'string' ? followOn : undefined,
      apptAt: typeof apptAt === 'number' ? apptAt : undefined,
    },
    c.now,
  )
  if ('error' in out) return fail(400, out.error)
  if (!(await updateHeld(c, leadId, c.uid, patchToRow(out.patch)))) fail(409, 'taken')

  const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null
  await event(c, lead!.office_id, leadId, c.uid, 'result', { result: r as string, note: cleanNote })
  if (out.patch.state === 'bin') await event(c, lead!.office_id, leadId, c.uid, 'bin')
  return { ok: true }
}

async function release(c: Ctx) {
  const leadId = leadIdOf(c.body)
  const lead = await leadById(c.admin, leadId)
  if (!lead) fail(404, 'no-lead')
  const role = await requireMember(c.admin, lead!.office_id, c.uid)
  if (role !== 'leader' && lead!.holder !== c.uid) fail(403, 'not-holder')
  if (lead!.state !== 'held' || !lead!.holder) fail(409, 'not-held')
  if (!(await updateHeld(c, leadId, lead!.holder!, patchToRow({ ...releasePatch(), lastTouch: c.now })))) fail(409, 'taken')
  await event(c, lead!.office_id, leadId, c.uid, 'release')
  return { ok: true }
}

/* ------------------------------------------------------------------ *
 * 组长
 * ------------------------------------------------------------------ */

/** 今天（马来西亚日期）每个人拿了几个（claim + assign）、记了几个（result） */
async function todayCounts(c: Ctx, officeId: string, uids: string[]) {
  const out: Record<string, { took: number; logged: number }> = {}
  for (const u of uids) out[u] = { took: 0, logged: 0 }
  if (uids.length === 0) return out
  const start = Date.parse(`${mytDate(c.now)}T00:00:00Z`) - MYT
  const rows = await readAll<{ uid: string; kind: string }>(
    (a, b) =>
      c.admin
        .from('sales_events')
        .select('id, uid, kind')
        .eq('office_id', officeId)
        .in('uid', uids)
        .in('kind', ['claim', 'assign', 'result'])
        .gte('at', iso(start))
        .order('id')
        .range(a, b),
    '读事件失败',
  )
  for (const e of rows) {
    const n = out[e.uid]
    if (!n) continue
    if (e.kind === 'result') n.logged += 1
    else n.took += 1
  }
  return out
}

async function leaderView(c: Ctx) {
  const office = await requireLeader(c)
  if (officeIdOf(c.body) !== office.id) fail(403, 'not-leader')
  await sweepOffice(c.admin, office.id, c.now)

  const members = await membersOf(c.admin, office.id)
  const names = nameMap(members)
  /* 一页一页读完：PostgREST 一次最多回 1000 行，多的会悄悄截掉 */
  const all = await readAll<LeadRow>(
    (a, b) =>
      c.admin.from('sales_leads').select('*').eq('office_id', office.id).eq('purged', false).order('id').range(a, b),
    '读线索失败',
  )
  const newest = (a: LeadRow, b: LeadRow) => (ms(b.received_at) ?? 0) - (ms(a.received_at) ?? 0)
  /* 池里和手上的全部；垃圾桶只带最近的 BIN_SHOWN 条（按最后一次动它） */
  const bin = all
    .filter((r) => r.state === 'bin')
    .sort((a, b) => (ms(b.last_touch) ?? 0) - (ms(a.last_touch) ?? 0))
    .slice(0, BIN_SHOWN)
  const rows = [...all.filter((r) => r.state !== 'bin'), ...bin].sort(newest)

  /* 只解开真的要回给组长的这些 */
  const leads = []
  for (const r of rows) {
    const l = rowToLead(r)
    leads.push({
      id: r.id,
      project: r.project ?? '',
      name: (await open(r.name_enc, c.key)) ?? '',
      phone: (await open(r.phone_enc, c.key)) ?? '',
      source: r.source ?? null,
      state: l.state,
      result: l.result,
      holder: l.holder,
      holderName: l.holder ? (names.get(l.holder) ?? '') : null,
      assigned: l.assigned,
      receivedAt: ms(r.received_at),
      pooledAt: ms(r.pooled_at) ?? ms(r.received_at),
      claimedAt: l.claimedAt,
      resultAt: l.resultAt,
      followOn: l.followOn,
      apptAt: l.apptAt,
      lastTouch: l.lastTouch,
      notInterested: l.notInterested,
    })
  }

  const viewRows = (check(
    await c.admin
      .from('sales_phone_views')
      .select('lead_id, uid, at')
      .eq('office_id', office.id)
      .order('at', { ascending: false })
      .range(0, 199),
    '读看号码记录失败',
  ) ?? []) as { lead_id: string; uid: string; at: string }[]

  const seats = seatList(await seatsIn(c.admin, office.id), names)
  return {
    leads,
    seats,
    members: members.map((m) => ({ uid: m.uid, name: m.display_name, removed: !!m.removed_at })),
    views: viewRows.map((v) => ({ leadId: v.lead_id, name: names.get(v.uid) ?? '', at: ms(v.at) })),
    counts: await todayCounts(c, office.id, seats.flatMap((s) => (s.uid ? [s.uid] : []))),
    scene: (office.scene_state ?? null) as object | null,
    legacyFull: office.legacy_full === true,
    code: null,
  }
}

/** 组长办公室里的一条线索（别的办公室的当作没有） */
async function leaderLead(c: Ctx, office: OfficeRow): Promise<LeadRow> {
  const lead = await leadById(c.admin, leadIdOf(c.body))
  if (!lead || lead.office_id !== office.id) fail(404, 'no-lead')
  return lead!
}

async function assign(c: Ctx) {
  const office = await requireLeader(c)
  const target = c.body.uid
  if (!isUuid(target)) fail(400, 'bad-uid')
  const lead = await leaderLead(c, office)
  if (target !== c.uid && (await roleIn(c.admin, office.id, target as string)) !== 'agent') fail(400, 'bad-uid')
  if (lead.state === 'bin') fail(409, 'in-bin')

  check(
    await c.admin
      .from('sales_leads')
      .update({
        state: 'held',
        holder: target,
        assigned: true,
        claimed_at: iso(c.now),
        result: null,
        result_at: null,
        follow_on: null,
        appt_at: null,
        last_touch: iso(c.now),
      })
      .eq('id', lead.id),
    '分配失败',
  )
  await event(c, office.id, lead.id, target as string, 'assign')
  return { ok: true }
}

async function restore(c: Ctx) {
  const office = await requireLeader(c)
  const lead = await leaderLead(c, office)
  const rows = check(
    await c.admin
      .from('sales_leads')
      .update(patchToRow({ ...releasePatch(), notInterested: 0, lastTouch: c.now }))
      .eq('id', lead.id)
      .eq('state', 'bin')
      .select('id'),
    '恢复失败',
  ) as unknown[] | null
  if (!rows || rows.length === 0) fail(409, 'not-bin')
  await event(c, office.id, lead.id, c.uid, 'restore')
  return { ok: true }
}

async function add(c: Ctx) {
  const office = await requireLeader(c)
  const { name, phone, project } = c.body
  if (name !== undefined && (typeof name !== 'string' || name.length > MAX_TEXT)) fail(400, 'bad-name')
  if (project !== undefined && (typeof project !== 'string' || project.length > MAX_TEXT)) fail(400, 'bad-project')
  const norm = typeof phone === 'string' && phone.length <= 40 ? normalizePhone(phone) : ''
  if (!norm) fail(400, 'bad-phone')

  const hash = await phoneHash(office.id, norm, c.key)
  const had = check(
    await c.admin.from('sales_leads').select('id').eq('office_id', office.id).eq('phone_hash', hash).maybeSingle(),
    '查重失败',
  )
  if (had) fail(409, 'exists')

  const id = crypto.randomUUID()
  const cleanName = typeof name === 'string' ? name.trim() : ''
  const { error } = await c.admin.from('sales_leads').insert({
    id,
    office_id: office.id,
    source: 'manual',
    source_key: null,
    phone_hash: hash,
    name_enc: cleanName ? await seal(cleanName, c.key) : null,
    phone_enc: await seal(norm, c.key),
    project: typeof project === 'string' ? project.trim() : '',
    received_at: iso(c.now),
    pooled_at: iso(c.now),
    state: 'pool',
    holder: null,
    assigned: false,
    result: null,
    claimed_at: null,
    result_at: null,
    follow_on: null,
    appt_at: null,
    not_interested: 0,
    last_touch: iso(c.now),
    alerted_at: null,
    purged: false,
  })
  if (error && (error as { code?: string }).code === '23505') fail(409, 'exists')
  if (error) throw new Error(`加线索失败：${error.message}`)
  await event(c, office.id, id, c.uid, 'add')
  return { ok: true, id }
}

async function rotateCode(c: Ctx) {
  const office = await requireLeader(c)
  return { code: await newOfficeCode(c, office) }
}

/** 换一个新的加入码（库里只存哈希），旧码马上作废 */
async function newOfficeCode(c: Ctx, office: OfficeRow): Promise<string> {
  const code = newCode()
  const { error } = await c.admin
    .from('office_join_codes')
    .upsert({ office_id: office.id, code_hash: await hashKey(code), created_at: iso(c.now) }, { onConflict: 'office_id' })
  if (error) throw new Error(`存加入码失败：${error.message}`)
  console.log('换加入码:', office.id)
  return code
}

async function remove(c: Ctx) {
  const office = await requireLeader(c)
  const target = c.body.uid
  if (!isUuid(target)) fail(400, 'bad-uid')
  if (target === c.uid) fail(400, 'bad-uid')
  const m = check(
    await c.admin.from('office_members').select('uid').eq('office_id', office.id).eq('uid', target).maybeSingle(),
    '读成员失败',
  )
  if (!m) fail(404, 'not-member')

  check(
    await c.admin.from('office_members').update({ removed_at: iso(c.now) }).eq('office_id', office.id).eq('uid', target),
    '移出成员失败',
  )
  const seat = await seatOf(c.admin, target as string)
  if (seat && seat.office_id === office.id) {
    check(await c.admin.rpc('sales_stand', { p_uid: target, p_reason: 'removed' }), 'sales_stand 失败')
  }
  const held = (check(
    await c.admin
      .from('sales_leads')
      .select('id')
      .eq('office_id', office.id)
      .eq('holder', target)
      .eq('state', 'held'),
    '读线索失败',
  ) ?? []) as { id: string }[]
  for (const l of held) {
    if (await updateHeld(c, l.id, target as string, patchToRow({ ...releasePatch(), lastTouch: c.now }))) {
      await event(c, office.id, l.id, target as string, 'removed_member')
    }
  }
  console.log('移出成员:', office.id, target, held.length, '条线索放回池')
  /* 被移出的人手上还有旧码：顺手换掉，新码只回这一次 */
  return { ok: true, code: await newOfficeCode(c, office) }
}

/* ------------------------------------------------------------------ */

const ACTIONS: Record<string, (c: Ctx) => Promise<unknown>> = {
  offices,
  join,
  room,
  sit,
  stand,
  call,
  claim,
  result,
  release,
  leader: leaderView,
  assign,
  restore,
  add,
  code: rotateCode,
  remove,
}

/** 这些动作可以顺便带回新的 room（body.withRoom = true，且带 officeId） */
const WITH_ROOM = new Set(['sit', 'stand', 'claim', 'result', 'release'])

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)

  try {
    const key = Deno.env.get('SALES_KEY') ?? ''
    if (key.length < 32) throw new Error('SALES_KEY 没设，或短于 32 个字符')

    const admin = await getAdmin()
    const uid = await callerUid(admin, req)
    if (!uid) return json({ error: 'auth' }, 401)

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad-body' }, 400)
    const action = body.action
    if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) return json({ error: 'bad-action' }, 400)

    const c: Ctx = { admin, uid, key, now: Date.now(), body }
    const out = await ACTIONS[action](c)
    /*
     * 销售室的动作做完，App 本来还要再叫一次 room 才看得到结果（又一趟来回）。
     * 带了 withRoom 和 officeId 的话，这里直接把新的 room 一起回去。
     * 动作失败的话上面已经抛了，不会走到这里。
     */
    if (body.withRoom === true && WITH_ROOM.has(action) && typeof body.officeId === 'string') {
      /* 人刚点过东西：算 active（座位不会因此被当成 idle 收掉） */
      return json({ ...(out as object), room: await room({ ...c, now: Date.now(), body: { ...body, active: true } }) }, 200)
    }
    return json(out, 200)
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.code }, e.status)
    console.error('sales 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
