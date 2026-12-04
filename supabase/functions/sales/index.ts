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
 *   room    { officeId, active }     → { seats, mySeat, myName, poolCount, heldCount, maxHeld, mine, reminders, scene, legacyFull }
 *                                      mine：拿过的全部，status held（在手上）/ back（回池了还能跟进）/
 *                                      locked（别人约到了，黄色，不能报）
 *                                      先收过期的座位和线索；坐着才看得到池子的数。
 *                                      自己拿过的坐不坐都看得到名字号码和 takenAt（几时拿的），
 *                                      露出号码记 sales_phone_views（同一人同一条每小时最多一行）。
 *   sit     { officeId, seat }       → { ok }   409 taken；组长 403 leader-no-seat
 *   stand                            → { ok }
 *   call    { officeId, leadId }     → { ok, callUntil }   点了号码要打电话：座位保留 45 分钟
 *                                      （没心跳也不收）；403 not-seated / not-holder（没拿过）。
 *                                      回来碰一下屏幕（room active: true）就清掉
 *   claim                            → { ok, leadId }   系统发下一个（Meta 新来的先）；
 *                                      403 not-seated / leader-no-seat / 409 full / empty
 *   result  { leadId, result, note?, apptAt? } → { ok }   400 规则的错（FOLLOWUP / OTHERS 固定 3 天，不选日期）
 *                                      持有人，或拿过的人（只记他自己那一行；APPT 会把线索锁到他手上）；
 *                                      没坐着也行。别人约到了 → 409 locked
 *   export  { officeId, leadIds }    → { ok }   下载 Excel 前登记（是成员、每条都拿过；坐不坐都行）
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
 *   remove  { uid } → { ok, code }   顺手换加入码（新码只回这一次），被移出的人旧码进不来；
 *                                    part time 的帐号一起停掉
 *   ptCreate { displayName, expiresAt } → { uid, token, expiresAt }   开 part time：系统开帐号，
 *                                    token 拼成 link（#/pt/<token>）给他，点开就登录（sales-pt），到期就停
 *   ptLink  { uid } → { token, expiresAt }   同一个 part time 再发一条 link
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
  checkResult,
  CLAIM_MS,
  dueReminder,
  followupEnds,
  isLocked,
  type Lead,
  type Mark,
  MAX_HELD,
  mytDate,
  normalizePhone,
  releasePatch,
  type Result,
  SEATS,
} from '../_shared/sales.ts'
import { phoneHash, seal } from '../_shared/seal.ts'
import { banUser, dropMember, ms, patchToRow, rowToLead, sweepOffice, type LeadRow } from '../_shared/salesSweep.ts'
import {
  check,
  expiredAt,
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
/** 「我的顾客」最多列这么多条（拿过的，最近拿的先）；下载一次也最多这么多 */
const MINE_SHOWN = 200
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

type MarkRow = {
  lead_id: string
  result: Result | null
  result_at: string | null
  follow_on: string | null
  appt_at: string | null
  first_at: string
}

/** 我拿过这条吗：我那一行（没有 → null） */
async function markOf(c: Ctx, leadId: string): Promise<MarkRow | null> {
  return (check(
    await c.admin
      .from('sales_lead_agents')
      .select('lead_id, result, result_at, follow_on, appt_at, first_at')
      .eq('lead_id', leadId)
      .eq('uid', c.uid)
      .maybeSingle(),
    '读拿过记录失败',
  ) ?? null) as MarkRow | null
}

/** 记下我报的结果（没有那一行就补上：组长分配的、旧版本留下的） */
async function saveMark(c: Ctx, officeId: string, leadId: string, uid: string, mark: Mark | null) {
  const row: Record<string, unknown> = { lead_id: leadId, uid, office_id: officeId }
  if (mark) {
    row.result = mark.result
    row.result_at = iso(mark.resultAt)
    row.follow_on = mark.followOn
    row.appt_at = mark.apptAt === null ? null : iso(mark.apptAt)
  }
  check(
    await c.admin.from('sales_lead_agents').upsert(row, { onConflict: 'lead_id,uid', ignoreDuplicates: !mark }),
    '记拿过失败',
  )
}

/** 手上这条还能留到什么时候（不会过期 → null）。和 sweepLead 同一套规则 */
function heldUntil(l: Lead, leaderUid: string | null): number | null {
  if (l.result === null) {
    if (leaderUid && l.holder === leaderUid) return null
    return l.claimedAt === null ? null : l.claimedAt + CLAIM_MS
  }
  return followupEnds(l)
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

  const [seats, members, poolRows, heldRows, markRows] = await Promise.all([
    seatsIn(c.admin, officeId),
    membersOf(c.admin, officeId),
    /* 池子只数个数：号码由系统发（claim），agent 不挑 */
    c.admin
      .from('sales_leads')
      .select('id')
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
    /* 拿过的（放回池之后也还在）：最近拿的先 */
    c.admin
      .from('sales_lead_agents')
      .select('lead_id, result, result_at, follow_on, appt_at, first_at')
      .eq('office_id', officeId)
      .eq('uid', c.uid)
      .order('first_at', { ascending: false })
      .range(0, MINE_SHOWN - 1)
      .then((r) => check(r, '读拿过记录失败')),
  ])
  const me = seats.find((s) => s.uid === c.uid) ?? null
  const names = nameMap(members)
  const marks = new Map(((markRows ?? []) as MarkRow[]).map((m) => [m.lead_id, m]))

  /* 拿过、现在不在我手上的：再读一次它们现在的样子 */
  const leads = new Map(((heldRows ?? []) as LeadRow[]).map((r) => [r.id, r]))
  const rest = [...marks.keys()].filter((id) => !leads.has(id))
  if (rest.length > 0) {
    const rows = (check(
      await c.admin.from('sales_leads').select('*').in('id', rest).eq('purged', false),
      '读线索失败',
    ) ?? []) as LeadRow[]
    for (const r of rows) leads.set(r.id, r)
  }

  /* 池子里还剩几条是能发给我的（我拿过的不会再发给我） */
  const poolCount = ((poolRows ?? []) as { id: string }[]).filter((p) => !marks.has(p.id)).length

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

  type Item = { order: [number, number]; out: Record<string, unknown> }
  const items: Item[] = []
  const views: Record<string, unknown>[] = []
  const reminders: { leadId: string; kind: 'followup' | 'appt'; at: string | number }[] = []
  let heldCount = 0
  for (const r of leads.values()) {
    if (r.state === 'bin' || r.purged) continue
    const l = rowToLead(r)
    const held = l.state === 'held' && l.holder === c.uid
    const locked = !held && isLocked(l)
    const m = marks.get(r.id)
    /* 在我手上：看线索本身；不在：看我自己那一行记的 */
    const mine: Lead = held
      ? l
      : {
          ...l,
          result: m?.result ?? null,
          followOn: m?.follow_on ? String(m.follow_on).slice(0, 10) : null,
          apptAt: ms(m?.appt_at),
        }
    if (held && !l.assigned && l.result !== 'appt') heldCount++
    const item: Record<string, unknown> = {
      id: r.id,
      project: r.project ?? '',
      status: held ? 'held' : locked ? 'locked' : 'back',
      result: mine.result,
      followOn: mine.followOn,
      apptAt: mine.apptAt,
      until: held ? heldUntil(l, office.owner_uid ?? null) : null,
      /* 我几时拿到的（拿过记录那一行；组长分配的、旧资料没有那一行就看 claimed_at） */
      takenAt: ms(m?.first_at) ?? (held ? l.claimedAt : null),
    }
    /* 自己拿过的：坐不坐都看得到名字号码（离开座位也要能继续跟进） */
    item.name = (await open(r.name_enc, c.key)) ?? ''
    const phone = await open(r.phone_enc, c.key)
    if (phone) {
      item.phone = phone
      views.push({ office_id: officeId, lead_id: r.id, uid: c.uid, at: iso(c.now) })
    }
    /* 手上的先（先拿的先），再是放回池的（最近动过的先），约到了的最后 */
    const order: [number, number] = held
      ? [0, l.claimedAt ?? 0]
      : [locked ? 2 : 1, -(ms(m?.result_at) ?? ms(m?.first_at) ?? 0)]
    items.push({ order, out: item })
    if (!locked) {
      const due = dueReminder(mine, c.now)
      if (due === 'followup') reminders.push({ leadId: r.id, kind: 'followup', at: mine.followOn as string })
      if (due === 'appt') reminders.push({ leadId: r.id, kind: 'appt', at: mine.apptAt as number })
    }
  }
  items.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1])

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
    /* 在办公室里走的时候头上的名字（成员的名字；组长不是成员 → 空） */
    myName: names.get(c.uid) ?? '',
    poolCount: me ? poolCount : 0,
    heldCount,
    maxHeld: MAX_HELD,
    mine: items.map((i) => i.out),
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

async function call(c: Ctx) {
  const officeId = officeIdOf(c.body)
  const leadId = leadIdOf(c.body)
  const [seat, lead, mark] = await Promise.all([seatOf(c.admin, c.uid), leadById(c.admin, leadId), markOf(c, leadId)])
  if (!seat || seat.office_id !== officeId) fail(403, 'not-seated')
  if (!lead || lead.office_id !== officeId) fail(403, 'not-holder')
  /* 手上的，或者拿过、放回池之后还在跟进的 */
  const holds = lead!.state === 'held' && lead!.holder === c.uid
  if (!holds && !mark) fail(403, 'not-holder')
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

/**
 * 拿一个：系统按顺序发（Meta 新来、没人拿过的先），agent 不挑。
 * 回 { ok, leadId }；409 full（手上满了）/ empty（池里没有能发给你的）
 */
async function claim(c: Ctx) {
  const seat = await seatOf(c.admin, c.uid)
  if (!seat) {
    /* 组长不坐、不拿：先说清楚为什么（不是「要先坐下」） */
    if (await ownedOffice(c.admin, c.uid)) fail(403, 'leader-no-seat')
    fail(403, 'not-seated')
  }
  const officeId = seat!.office_id
  const info = await memberOf(c.admin, officeId, c.uid)
  if (!info.role || !info.office) fail(403, 'not-member')
  if (info.role === 'leader') fail(403, 'leader-no-seat')
  await sweepOffice(c.admin, officeId, c.now, { ownerUid: info.office!.owner_uid })
  const res = check(
    await c.admin.rpc('sales_claim_next', { p_uid: c.uid, p_office: officeId, p_max: MAX_HELD }),
    'sales_claim_next 失败',
  )
  if (res === 'full' || res === 'empty') fail(409, res as string)
  if (!isUuid(res)) throw new Error(`sales_claim_next 回了没见过的：${String(res)}`)
  return { ok: true, leadId: res as string }
}

/**
 * 报结果。
 *   在我手上：照规则改线索（NPU 回池、FOLLOWUP 留 3 天……），也记在我那一行。
 *   拿过、不在我手上（放回池了 / 在别人手上）：只记在我那一行，线索不动 ——
 *     除了 APPT：线索拿到我手上锁住，别的拿过的人就不能再报（他们看到黄色）。
 *   已经有别人约到了：409 locked。
 */
async function result(c: Ctx) {
  const leadId = leadIdOf(c.body)
  const r = c.body.result
  if (typeof r !== 'string' || !(RESULTS as string[]).includes(r)) fail(400, 'bad-result')
  /* FOLLOWUP / OTHERS 的跟进日服务端自己定（今天起第 3 天），客户端传来的日期不看 */
  const { note, apptAt } = c.body
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > MAX_NOTE)) {
    fail(400, 'bad-note')
  }
  if (
    apptAt !== undefined &&
    apptAt !== null &&
    (typeof apptAt !== 'number' || !Number.isFinite(apptAt) || apptAt <= c.now)
  ) {
    fail(400, 'need-time')
  }
  const input = {
    note: typeof note === 'string' ? note : undefined,
    apptAt: typeof apptAt === 'number' ? apptAt : undefined,
  }

  const lead = await leadById(c.admin, leadId)
  if (!lead) fail(404, 'no-lead')
  const officeId = lead!.office_id
  /* 没坐着也能报（老板定的）：站起来之后还能把手上的报完 */
  await requireMember(c.admin, officeId, c.uid)
  const l = rowToLead(lead!)
  let binned = false

  if (l.state === 'held' && l.holder === c.uid) {
    const out = applyResult(l, r as Result, input, c.now)
    if ('error' in out) return fail(400, out.error)
    if (!(await updateHeld(c, leadId, c.uid, patchToRow(out.patch)))) fail(409, 'taken')
    await saveMark(c, officeId, leadId, c.uid, out.mark)
    binned = out.patch.state === 'bin'
  } else {
    if (!(await markOf(c, leadId))) fail(403, 'not-holder')
    if (lead!.purged || l.state === 'bin') fail(409, 'in-bin')
    if (isLocked(l)) fail(409, 'locked')
    const chk = checkResult(r as Result, input, c.now)
    if ('error' in chk) return fail(400, chk.error)
    if (r === 'appt') {
      /* 带着读到的那一刻的样子做条件：同时有人改了它（拿走、也约到了）就改不到 */
      let q = c.admin
        .from('sales_leads')
        .update(
          patchToRow({
            state: 'held',
            holder: c.uid,
            assigned: false,
            claimedAt: c.now,
            result: 'appt',
            resultAt: c.now,
            followOn: null,
            apptAt: chk.mark.apptAt,
            lastTouch: c.now,
          }),
        )
        .eq('id', leadId)
        .eq('state', l.state)
      q = l.holder === null ? q.is('holder', null) : q.eq('holder', l.holder)
      q = l.result === null ? q.is('result', null) : q.eq('result', l.result)
      const rows = check(await q.select('id'), '改线索失败') as unknown[] | null
      if (!rows || rows.length === 0) fail(409, 'taken')
    }
    await saveMark(c, officeId, leadId, c.uid, chk.mark)
  }

  const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : null
  await event(c, officeId, leadId, c.uid, 'result', { result: r as string, note: cleanNote })
  if (binned) await event(c, officeId, leadId, c.uid, 'bin')
  return { ok: true }
}

/**
 * 下载 Excel 之前登记一下：哪些号码被这个人下载了（每条一行 export 事件，组长查得到）。
 * 文件在手机上生成，号码本来就在「我的顾客」里；这里只认可、记下。
 * 要是这间的成员（过期的 part time 不行），而且每一条都是自己拿过的；坐不坐都行。
 */
async function exportLeads(c: Ctx) {
  const officeId = officeIdOf(c.body)
  const ids = c.body.leadIds
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MINE_SHOWN || !ids.every(isUuid)) fail(400, 'bad-lead')
  const unique = [...new Set(ids as string[])]
  await requireMemberOffice(c.admin, officeId, c.uid)
  const rows = (check(
    await c.admin
      .from('sales_lead_agents')
      .select('lead_id')
      .eq('office_id', officeId)
      .eq('uid', c.uid)
      .in('lead_id', unique),
    '读拿过记录失败',
  ) ?? []) as { lead_id: string }[]
  if (rows.length !== unique.length) fail(403, 'not-holder')
  check(
    await c.admin
      .from('sales_events')
      .insert(unique.map((id) => ({ office_id: officeId, lead_id: id, uid: c.uid, kind: 'export', at: iso(c.now) }))),
    '记下载失败',
  )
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
    members: members.map((m) => ({
      uid: m.uid,
      name: m.display_name,
      removed: !!m.removed_at || expiredAt(m, c.now),
      parttime: !!m.parttime,
      expiresAt: ms(m.expires_at),
    })),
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
        ever_claimed: true,
      })
      .eq('id', lead.id),
    '分配失败',
  )
  /* 分给他的也算他拿过：放回池之后照样看得到、可以跟进 */
  await saveMark(c, office.id, lead.id, target as string, null)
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
    await c.admin
      .from('office_members')
      .select('uid, parttime')
      .eq('office_id', office.id)
      .eq('uid', target)
      .maybeSingle(),
    '读成员失败',
  ) as { uid: string; parttime?: boolean | null } | null
  if (!m) fail(404, 'not-member')

  await dropMember(c.admin, office.id, target as string, c.now, 'removed')
  /* part time 的帐号是系统开的、只用在这里：一起停掉，link 也就进不来了 */
  if (m!.parttime) {
    check(
      await c.admin.from('office_members').update({ expires_at: iso(c.now) }).eq('office_id', office.id).eq('uid', target),
      '改期限失败',
    )
    await banUser(c.admin, target as string)
  }
  console.log('移出成员:', office.id, target)
  /* 被移出的人手上还有旧码：顺手换掉，新码只回这一次 */
  return { ok: true, code: await newOfficeCode(c, office) }
}

/* ------------------------------------------------------------------ *
 * Part time：组长发临时 link，点开就登录（帐号由系统开），到期就停
 * ------------------------------------------------------------------ */

/** 最长能开多久 */
const PT_MAX_MS = 90 * 86400_000

/** link 里的那一串：32 字节随机，base64url。库里只存哈希 */
function newPtToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function issuePtLink(c: Ctx, officeId: string, uid: string): Promise<string> {
  const token = newPtToken()
  check(
    await c.admin.from('sales_pt_links').insert({ token_hash: await hashKey(token), office_id: officeId, uid, created_at: iso(c.now) }),
    '存 link 失败',
  )
  return token
}

/** 新的 part time：{ displayName, expiresAt（毫秒） } → { uid, token, expiresAt } */
async function ptCreate(c: Ctx) {
  const office = await requireLeader(c)
  const name = typeof c.body.displayName === 'string' ? c.body.displayName.trim() : ''
  if (!name || name.length > MAX_NAME) fail(400, 'need-name')
  const until = c.body.expiresAt
  if (typeof until !== 'number' || !Number.isFinite(until) || until <= c.now) fail(400, 'bad-expiry')
  if ((until as number) - c.now > PT_MAX_MS) fail(400, 'bad-expiry')

  /* 帐号：随便一个收不到信的地址 + 不告诉任何人的密码。登录只走 link（sales-pt） */
  const { data, error } = await c.admin.auth.admin.createUser({
    email: `pt-${crypto.randomUUID()}@parttime.invalid`,
    password: newPtToken(),
    email_confirm: true,
    app_metadata: { sales_parttime: office.id },
  })
  if (error || !data?.user?.id) throw new Error(`开 part time 帐号失败：${error?.message ?? '没有 user'}`)
  const uid = data.user.id as string

  check(
    await c.admin.from('office_members').insert({
      office_id: office.id,
      uid,
      display_name: name,
      parttime: true,
      expires_at: iso(until as number),
    }),
    '加成员失败',
  )
  const token = await issuePtLink(c, office.id, uid)
  await event(c, office.id, null, uid, 'pt_create')
  return { uid, token, expiresAt: until }
}

/** 同一个 part time 再发一条 link（丢了 / 换手机）：旧的 link 照样能用到期 */
async function ptLink(c: Ctx) {
  const office = await requireLeader(c)
  const target = c.body.uid
  if (!isUuid(target)) fail(400, 'bad-uid')
  const m = check(
    await c.admin
      .from('office_members')
      .select('uid, parttime, removed_at, expires_at')
      .eq('office_id', office.id)
      .eq('uid', target)
      .maybeSingle(),
    '读成员失败',
  ) as MemberRow | null
  if (!m || !m.parttime) fail(404, 'not-member')
  if (m!.removed_at || expiredAt(m, c.now)) fail(409, 'expired')
  return { token: await issuePtLink(c, office.id, target as string), expiresAt: ms(m!.expires_at) }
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
  export: exportLeads,
  leader: leaderView,
  assign,
  restore,
  add,
  code: rotateCode,
  remove,
  ptCreate,
  ptLink,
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
