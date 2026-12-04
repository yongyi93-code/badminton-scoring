/* ------------------------------------------------------------------ *
 * 销售部：组长电脑调的这个函数（推线索进来、定时扫、导出到组长的 Google 表格）
 *
 * 组长的办公室电脑只带 x-office-key，没有用户登录令牌：
 *
 *   POST /sales-office   header x-office-key
 *   body { action, ... }   → 200 结果 | 401 钥匙不对 | 400 { error: <短代码> } | 500 { error: 'server' }
 *
 *   push   { leads: { key, name, phone, project, at /* ISO *\/ }[] }   最多 200 条
 *          → { added, known, bad }
 *          按 source_key = key 去重，再按号码（phone_hash）去重；已经认得的号码
 *          （包括在垃圾桶里、被人持有的）一概不动，算 known；号码不对 / 字段不是
 *          字符串 / at 不是时间算 bad，不报错。新线索进池子，received_at = at。
 *   tick   { scene?: { agents: Record<string, 'working'|'idle'|'done'|'error'> }, name? }
 *          → { alerts: { leadId, project, waitedMin }[] }
 *          收过期的座位和线索（sweepOffice）、存办公室场景和名字、给持有人推送提醒、
 *          列出在池里等了 ≥ 30 分钟还没提醒过的线索（并记下已提醒）、
 *          清掉 90 天没动过的线索的名字、号码、号码哈希和事件备注。
 *   export → { leads, events, attendance }   名字号码是明文（给组长自己的表格），
 *          被清掉的线索名字号码是空的；出勤是最近 90 天（马来西亚日期）每人每天一行
 *   legacy { full: boolean } → { ok }   设 offices.legacy_full
 *
 * 推送：每条线索每个马来西亚日期最多一次（记成一条 remind 事件）。推送文字里
 * 不放客户的名字和号码（锁屏谁都看得到）。某台设备推失败不影响这一轮；
 * 提醒事件只在「至少一台设备推成功」或「这个人根本没有订阅」时才记 ——
 * 全部失败就不记，下一轮再试，而没订阅的不记的话会每轮都重试到天荒地老。
 *
 * 名字和号码在库里是密文（_shared/seal.ts），钥匙是 SALES_KEY（和 sales 函数同一把）。
 *
 * -------------------------------------------------------------------
 * 部署：supabase functions deploy sales-office --no-verify-jwt
 *
 * 和 office-earn 同一个理由：办公室电脑没有用户令牌，网关默认验 JWT 的话请求
 * 进不来。这个函数关掉网关那一道，自己用 x-office-key 验身份（officeOf），
 * 不看 Authorization。
 * 需要的 secret：SALES_KEY、VAPID_PUBLIC_KEY、VAPID_PRIVATE_KEY（和 notify-social 同一套）
 * ------------------------------------------------------------------ */

import webpush from 'npm:web-push@3.6.7'
import { CORS, describe, getAdmin, json, officeOf, type Admin } from '../_shared/admin.ts'
import { dueReminder, isLocked, type Lead, mytDate, normalizePhone, PURGE_MS, UNCLAIMED_ALERT_MS } from '../_shared/sales.ts'
import { phoneHash, seal } from '../_shared/seal.ts'
import { ms, rowToLead, sweepOffice, type LeadRow } from '../_shared/salesSweep.ts'
import { check, Fail, fail, iso, membersOf, nameMap, open, readAll } from '../_shared/salesDb.ts'

/*
 * VAPID 等真的要推送时才设：在模块顶层设的话，钥匙没设或设错，
 * setVapidDetails 一抛错整个函数就起不来（推线索、tick、导出、连 CORS 预检都 500）。
 * 放在这里，抛错只会让这一轮的提醒不记、下一轮再试。
 */
let vapidReady = false
function useVapid() {
  if (vapidReady) return
  webpush.setVapidDetails(
    'mailto:rally@example.com',
    Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
    Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
  )
  vapidReady = true
}

const MAX_PUSH = 200
const MAX_OFFICE_NAME = 60
const MAX_TEXT = 100
/** 办公室发来的 key 是 64 位 sha256 十六进制；更长的算 bad（.in() 的值要进网址，不能太长） */
const MAX_KEY = 80
/** .in() 一次最多带几个值：PostgREST 把它放在网址里，太长网关直接拒 */
const IN_CHUNK = 100
const chunks = <T,>(a: T[]): T[][] =>
  Array.from({ length: Math.ceil(a.length / IN_CHUNK) }, (_, i) => a.slice(i * IN_CHUNK, (i + 1) * IN_CHUNK))
const DAY = 86400_000
const AGENT_STATES = ['working', 'idle', 'done', 'error']

type Ctx = { admin: Admin; officeId: string; ownerUid: string; key: string; now: number; body: Record<string, unknown> }
type Row = Record<string, unknown>

/* ------------------------------------------------------------------ *
 * push
 * ------------------------------------------------------------------ */

type Incoming = { key: string; name: string; phone: string; norm: string; project: string; at: number }

function parseLead(v: unknown): Incoming | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = v as Row
  const { key, name, phone, project, at } = r
  if (typeof key !== 'string' || typeof name !== 'string' || typeof phone !== 'string') return null
  if (typeof project !== 'string' || typeof at !== 'string') return null
  const k = key.trim()
  const t = Date.parse(at)
  const norm = phone.length <= 40 ? normalizePhone(phone) : ''
  if (!k || k.length > MAX_KEY || !norm || !Number.isFinite(t)) return null
  return {
    key: k,
    name: name.trim().slice(0, MAX_TEXT),
    phone,
    norm,
    project: project.trim().slice(0, MAX_TEXT),
    at: t,
  }
}

async function pushLeads(c: Ctx) {
  const list = c.body.leads
  if (!Array.isArray(list)) return fail(400, 'bad-leads')
  if (list.length > MAX_PUSH) return fail(400, 'too-many')

  let bad = 0
  let known = 0
  const good: (Incoming & { hash: string })[] = []
  const seenKeys = new Set<string>()
  const seenHashes = new Set<string>()
  for (const raw of list) {
    const l = parseLead(raw)
    if (!l) {
      bad += 1
      continue
    }
    const hash = await phoneHash(c.officeId, l.norm, c.key)
    if (seenKeys.has(l.key) || seenHashes.has(hash)) {
      known += 1
      continue
    }
    seenKeys.add(l.key)
    seenHashes.add(hash)
    good.push({ ...l, hash })
  }
  if (good.length === 0) return { added: 0, known, bad }

  /* 库里已经有的：同 key 或同号码（不管在池里、被持有、还是在垃圾桶），一概不动 */
  const found: { source_key: string | null; phone_hash: string }[] = []
  for (const col of ['source_key', 'phone_hash'] as const) {
    const vals = good.map((g) => (col === 'source_key' ? g.key : g.hash))
    for (const part of chunks(vals)) {
      found.push(
        ...((check(
          await c.admin.from('sales_leads').select('source_key, phone_hash').eq('office_id', c.officeId).in(col, part),
          '查重失败',
        ) ?? []) as { source_key: string | null; phone_hash: string }[]),
      )
    }
  }
  const haveKeys = new Set(found.map((r) => r.source_key))
  const haveHashes = new Set(found.map((r) => r.phone_hash))

  const rows: Row[] = []
  for (const g of good) {
    if (haveKeys.has(g.key) || haveHashes.has(g.hash)) {
      known += 1
      continue
    }
    rows.push({
      id: crypto.randomUUID(),
      office_id: c.officeId,
      source: 'sheet',
      source_key: g.key,
      phone_hash: g.hash,
      name_enc: g.name ? await seal(g.name, c.key) : null,
      phone_enc: await seal(g.norm, c.key),
      project: g.project,
      received_at: iso(g.at),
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
  }

  let added = 0
  if (rows.length > 0) {
    const { error } = await c.admin.from('sales_leads').insert(rows)
    if (!error) added = rows.length
    else if ((error as { code?: string }).code === '23505') {
      /* 同时来了两次，撞上了唯一约束：一条一条插，撞上的算 known */
      for (const r of rows) {
        const { error: e1 } = await c.admin.from('sales_leads').insert(r)
        if (!e1) added += 1
        else if ((e1 as { code?: string }).code === '23505') known += 1
        else throw new Error(`写线索失败：${e1.message}`)
      }
    } else throw new Error(`写线索失败：${error.message}`)
  }
  return { added, known, bad }
}

/* ------------------------------------------------------------------ *
 * tick
 * ------------------------------------------------------------------ */

function parseScene(v: unknown): { agents: Record<string, string> } | undefined {
  if (v === undefined || v === null) return undefined
  const agents = (v as { agents?: unknown }).agents
  if (!agents || typeof agents !== 'object' || Array.isArray(agents)) return fail(400, 'bad-scene')
  const out: Record<string, string> = {}
  for (const [k, s] of Object.entries(agents as Row)) {
    if (typeof s !== 'string' || !AGENT_STATES.includes(s) || k.length > 60) return fail(400, 'bad-scene')
    out[k] = s
  }
  return { agents: out }
}

type Sub = { endpoint: string; p256dh: string; auth: string; lang?: string | null }

/** 推给这个人的每一台设备。返回成功几台；订阅作废（404/410）的顺手删掉 */
async function pushToUser(
  admin: Admin,
  uid: string,
  text: { zh: string; en: string },
  tag: string,
): Promise<{ subs: number; sent: number }> {
  const { data, error } = await admin
    .from('push_subscribers')
    .select('endpoint,p256dh,auth,lang')
    .eq('user_id', uid)
  if (error) throw new Error(`读订阅失败：${error.message}`)
  const subs = (data ?? []) as Sub[]
  if (subs.length > 0) useVapid()
  const results = await Promise.allSettled(
    subs.map(async (s) => {
      const payload = JSON.stringify({
        title: 'PROP AI',
        body: s.lang === 'en' ? text.en : text.zh,
        tag,
        url: './',
      })
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload)
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode
        console.error('推送失败:', code, describe(e), '| endpoint:', s.endpoint.slice(0, 60))
        if (code === 404 || code === 410) {
          await admin.from('push_subscribers').delete().eq('endpoint', s.endpoint)
        }
        throw e
      }
    }),
  )
  return { subs: subs.length, sent: results.filter((r) => r.status === 'fulfilled').length }
}

async function sendReminders(c: Ctx): Promise<void> {
  /* 手上的（看线索本身）+ 拿过、放回池还在跟进的（看他自己那一行） */
  const [heldRes, markRes] = await Promise.all([
    c.admin.from('sales_leads').select('*').eq('office_id', c.officeId).eq('state', 'held').eq('purged', false),
    c.admin
      .from('sales_lead_agents')
      .select('lead_id, uid, result, follow_on, appt_at')
      .eq('office_id', c.officeId)
      .in('result', ['followup', 'appt']),
  ])
  const held = (check(heldRes, '读线索失败') ?? []) as LeadRow[]
  const marks = (check(markRes, '读拿过记录失败') ?? []) as {
    lead_id: string
    uid: string
    result: Lead['result']
    follow_on: string | null
    appt_at: string | null
  }[]
  const byId = new Map(held.map((r) => [r.id, r]))
  const missing = [...new Set(marks.map((m) => m.lead_id).filter((id) => !byId.has(id)))]
  for (const part of chunks(missing)) {
    const rows = (check(
      await c.admin.from('sales_leads').select('*').in('id', part).eq('purged', false),
      '读线索失败',
    ) ?? []) as LeadRow[]
    for (const r of rows) byId.set(r.id, r)
  }

  const today = mytDate(c.now)
  const sentToday = new Set(
    ((check(
      await c.admin
        .from('sales_events')
        .select('lead_id, uid, at')
        .eq('office_id', c.officeId)
        .eq('kind', 'remind')
        .gte('at', iso(c.now - 2 * DAY)),
      '读提醒记录失败',
    ) ?? []) as { lead_id: string; uid: string | null; at: string }[])
      .filter((e) => mytDate(ms(e.at) ?? 0) === today)
      .map((e) => `${e.lead_id}:${e.uid}`),
  )

  /* 谁 → 种类 → 该提醒的线索 */
  const due = new Map<string, Map<'followup' | 'appt', string[]>>()
  const add = (uid: string, id: string, l: Lead) => {
    if (sentToday.has(`${id}:${uid}`)) return
    const kind = dueReminder(l, c.now)
    if (!kind) return
    const byKind = due.get(uid) ?? new Map()
    byKind.set(kind, [...(byKind.get(kind) ?? []), id])
    due.set(uid, byKind)
  }
  for (const r of held) if (r.holder) add(r.holder, r.id, rowToLead(r))
  for (const m of marks) {
    const r = byId.get(m.lead_id)
    if (!r || r.purged || r.state === 'bin') continue
    const l = rowToLead(r)
    /* 在他手上的上面已经算过；别人约到了的不再提醒 */
    if (l.state === 'held' && l.holder === m.uid) continue
    if (isLocked(l)) continue
    add(m.uid, r.id, {
      ...l,
      result: m.result,
      followOn: m.follow_on ? String(m.follow_on).slice(0, 10) : null,
      apptAt: ms(m.appt_at),
    })
  }

  for (const [uid, byKind] of due) {
    for (const [kind, ids] of byKind) {
      const n = ids.length
      const text =
        kind === 'followup'
          ? { zh: `📞 今天要跟进 ${n} 个顾客`, en: `📞 ${n} customer(s) to follow up today` }
          : { zh: `📅 24 小时内有 ${n} 个约看房`, en: `📅 ${n} viewing(s) in the next 24 hours` }
      try {
        const res = await pushToUser(c.admin, uid, text, `sales-${kind}`)
        /* 至少一台推成功，或根本没有订阅，才算提醒过；全部失败下一轮再试 */
        if (res.subs > 0 && res.sent === 0) continue
      } catch (e) {
        console.error('提醒失败:', describe(e))
        continue
      }
      const { error } = await c.admin.from('sales_events').insert(
        ids.map((id) => ({ office_id: c.officeId, lead_id: id, uid, kind: 'remind', result: null, note: kind, at: iso(c.now) })),
      )
      if (error) throw new Error(`记提醒失败：${error.message}`)
    }
  }
}

async function tick(c: Ctx) {
  const scene = parseScene(c.body.scene)
  let name: string | undefined
  if (c.body.name !== undefined) {
    if (typeof c.body.name !== 'string' || c.body.name.trim().length > MAX_OFFICE_NAME) return fail(400, 'bad-name')
    name = c.body.name.trim()
  }
  const patch: Row = {}
  if (scene) patch.scene_state = scene
  if (name !== undefined) patch.name = name
  if (Object.keys(patch).length > 0) {
    check(await c.admin.from('offices').update(patch).eq('id', c.officeId), '存办公室失败')
  }

  await sweepOffice(c.admin, c.officeId, c.now)

  /*
   * 90 天没动过的：名字和号码清掉，号码的哈希也清成 null —— 同一个人以后再填表
   * 就是一条新线索（唯一键允许很多个 null），不会被当成「认得」丢掉。
   * 这条线索的事件备注（OTHERS 写的那句）也一起清掉。
   * 更新自己再带一遍 last_touch / purged 做条件：读和写之间有人刚动过这条线索，
   * 就改不到它（清掉的东西找不回来）。没号码就没法打：池里的、被持有的都进垃圾桶。
   */
  const cutoff = iso(c.now - PURGE_MS)
  const stale = (check(
    await c.admin
      .from('sales_leads')
      .select('id, state')
      .eq('office_id', c.officeId)
      .eq('purged', false)
      .lt('last_touch', cutoff),
    '读过期线索失败',
  ) ?? []) as { id: string; state: string }[]
  const wipe = { name_enc: null, phone_enc: null, phone_hash: null, purged: true }
  const purged: string[] = []
  for (const part of chunks(stale.filter((s) => s.state === 'pool').map((s) => s.id))) {
    const rows = (check(
      await c.admin
        .from('sales_leads')
        .update({ ...wipe, state: 'bin' })
        .in('id', part)
        .eq('state', 'pool')
        .eq('purged', false)
        .lt('last_touch', cutoff)
        .select('id'),
      '清个人资料失败',
    ) ?? []) as { id: string }[]
    purged.push(...rows.map((r) => r.id))
  }
  /*
   * 被持有的也进垃圾桶（holder 留着，导出看得到是谁的）。以前保持 held：
   * 但 room / 组长屏都不显示清过的线索、过期扫描也跳过它，
   * sales_claim 却照样把它算进「手上的名额」—— 持有人凭空少一个位子，永远拿不回来。
   */
  for (const part of chunks(stale.filter((s) => s.state !== 'pool').map((s) => s.id))) {
    const rows = (check(
      await c.admin
        .from('sales_leads')
        .update({ ...wipe, state: 'bin' })
        .in('id', part)
        .eq('purged', false)
        .lt('last_touch', cutoff)
        .select('id'),
      '清个人资料失败',
    ) ?? []) as { id: string }[]
    purged.push(...rows.map((r) => r.id))
  }
  /* 旧版本清过、还卡在 held 的（占着持有人的位子）：一并放进垃圾桶 */
  check(
    await c.admin
      .from('sales_leads')
      .update({ state: 'bin' })
      .eq('office_id', c.officeId)
      .eq('purged', true)
      .eq('state', 'held'),
    '收清过的线索失败',
  )
  for (const part of chunks(purged)) {
    check(
      await c.admin.from('sales_events').update({ note: null }).eq('office_id', c.officeId).in('lead_id', part),
      '清备注失败',
    )
  }

  await sendReminders(c)

  /* 池里等太久的：列出来，并记下，不重复报 */
  const waiting = (check(
    await c.admin
      .from('sales_leads')
      .select('id, project, received_at, last_touch')
      .eq('office_id', c.officeId)
      .eq('state', 'pool')
      .eq('purged', false)
      .is('alerted_at', null)
      .lte('received_at', iso(c.now - UNCLAIMED_ALERT_MS))
      .lte('last_touch', iso(c.now - UNCLAIMED_ALERT_MS)),
    '读池子失败',
  ) ?? []) as { id: string; project: string | null; received_at: string; last_touch: string }[]
  let alerts: { leadId: string; project: string; waitedMin: number }[] = []
  if (waiting.length > 0) {
    /* 带着 alerted_at 为空做条件：两台同时 tick 也只有一个拿到这条 */
    const won = new Set<string>()
    for (const part of chunks(waiting.map((w) => w.id))) {
      const changed = (check(
        await c.admin.from('sales_leads').update({ alerted_at: iso(c.now) }).in('id', part).is('alerted_at', null).select('id'),
        '记已提醒失败',
      ) ?? []) as { id: string }[]
      for (const r of changed) won.add(r.id)
    }
    /* 等待从 received_at 和 last_touch 里较晚的那个算起（补录的旧线索、放回池的线索都是从进池那一刻起等） */
    const since = (w: (typeof waiting)[number]) => Math.max(ms(w.received_at) ?? 0, ms(w.last_touch) ?? 0)
    alerts = waiting
      .filter((w) => won.has(w.id))
      .sort((a, b) => since(a) - since(b))
      .map((w) => ({
        leadId: w.id,
        project: w.project ?? '',
        waitedMin: Math.max(0, Math.floor((c.now - since(w)) / 60_000)),
      }))
  }
  return { alerts }
}

/* ------------------------------------------------------------------ *
 * export / legacy
 * ------------------------------------------------------------------ */

const hhmm = (t: number) => new Date(t + 8 * 3600_000).toISOString().slice(11, 16)

async function exportAll(c: Ctx) {
  const members = await membersOf(c.admin, c.officeId)
  const names = nameMap(members)
  const nameOf = (uid: string | null) => (uid ? (names.get(uid) ?? (uid === c.ownerUid ? 'Leader' : '')) : '')

  const leadRows = await readAll<LeadRow>(
    (a, b) => c.admin.from('sales_leads').select('*').eq('office_id', c.officeId).order('id').range(a, b),
    '读线索失败',
  )
  const leads = []
  for (const r of leadRows.sort((x, y) => (ms(x.received_at) ?? 0) - (ms(y.received_at) ?? 0))) {
    const purged = r.purged === true
    leads.push({
      id: r.id,
      name: purged ? '' : ((await open(r.name_enc, c.key)) ?? ''),
      phone: purged ? '' : ((await open(r.phone_enc, c.key)) ?? ''),
      project: (r.project as string) ?? '',
      receivedAt: r.received_at,
      state: r.state,
      holderName: nameOf(r.holder),
      result: r.result ?? null,
      followOn: r.follow_on ? String(r.follow_on).slice(0, 10) : null,
      apptAt: r.appt_at ?? null,
      notInterested: Number(r.not_interested ?? 0),
    })
  }

  const eventRows = await readAll<Row>(
    (a, b) => c.admin.from('sales_events').select('*').eq('office_id', c.officeId).order('id').range(a, b),
    '读事件失败',
  )
  const events = eventRows
    .sort((x, y) => (ms(x.at) ?? 0) - (ms(y.at) ?? 0))
    .map((e) => ({
      at: e.at,
      leadId: e.lead_id ?? null,
      who: nameOf((e.uid as string | null) ?? null),
      kind: e.kind,
      result: e.result ?? null,
      note: e.note ?? null,
    }))

  /* 出勤：最近 90 天（马来西亚日期），每人每天一行，同一天的几次坐加起来；还坐着的算到现在 */
  const firstDay = mytDate(c.now - 90 * DAY)
  const sits = await readAll<Row>(
    (a, b) =>
      c.admin
        .from('sales_attendance')
        .select('*')
        .eq('office_id', c.officeId)
        .gte('sat_at', iso(Date.parse(`${firstDay}T00:00:00+08:00`)))
        .order('id')
        .range(a, b),
    '读出勤失败',
  )
  const days = new Map<string, { date: string; uid: string; first: number; ms: number }>()
  for (const s of sits) {
    const sat = ms(s.sat_at)
    if (sat === null) continue
    const end = Math.min(ms(s.stood_at) ?? c.now, c.now)
    const date = mytDate(sat)
    const k = `${date}|${s.uid as string}`
    const d = days.get(k) ?? { date, uid: s.uid as string, first: sat, ms: 0 }
    d.first = Math.min(d.first, sat)
    d.ms += Math.max(0, end - sat)
    days.set(k, d)
  }
  const attendance = [...days.values()]
    .map((d) => ({ date: d.date, name: nameOf(d.uid), firstSat: hhmm(d.first), minutes: Math.round(d.ms / 60_000) }))
    .sort((a, b) => (a.date === b.date ? a.name.localeCompare(b.name) : a.date.localeCompare(b.date)))

  return { leads, events, attendance }
}

async function legacy(c: Ctx) {
  if (typeof c.body.full !== 'boolean') return fail(400, 'bad-full')
  check(await c.admin.from('offices').update({ legacy_full: c.body.full }).eq('id', c.officeId), '存失败')
  return { ok: true }
}

const ACTIONS: Record<string, (c: Ctx) => Promise<unknown>> = { push: pushLeads, tick, export: exportAll, legacy }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)

  try {
    const admin = await getAdmin()
    const office = await officeOf(admin, req)
    if (!office) return json({ error: '办公室钥匙不对' }, 401)

    const key = Deno.env.get('SALES_KEY') ?? ''
    if (key.length < 32) throw new Error('SALES_KEY 没设，或短于 32 个字符')

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad-body' }, 400)
    const action = body.action
    if (typeof action !== 'string' || !Object.hasOwn(ACTIONS, action)) return json({ error: 'bad-action' }, 400)

    return json(
      await ACTIONS[action]({ admin, officeId: office.officeId, ownerUid: office.uid, key, now: Date.now(), body }),
      200,
    )
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.code }, e.status)
    console.error('sales-office 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
