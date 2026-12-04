import { pick } from '@/lib/i18n'
import { supabase } from '@/lib/supabase'

/* ------------------------------------------------------------------ *
 * 销售部（客户端这一半）
 *
 * 服务端是 supabase/functions/sales：所有读写都走它，客户端碰不到
 * 线索表。这里只做三件事：叫它、把它的短代码翻成人话、几个纯小工具。
 * 号码只在「我的顾客」（坐着的时候）和组长那一屏出现 —— 这里不缓存任何一条。
 * ------------------------------------------------------------------ */

export type Result = 'npu' | 'followup' | 'appt' | 'not_interested' | 'others'

export type OfficeRole = 'leader' | 'agent'
export type OfficeItem = { id: string; name: string; role: OfficeRole }

export type SeatItem = { seat: number; name: string | null; me: boolean }
/** held：在我手上；back：放回池了、我还能跟进；locked：别的 agent 约到了（黄色，不能报） */
export type MineStatus = 'held' | 'back' | 'locked'
export type MineItem = {
  id: string
  project: string
  status: MineStatus
  /** 在手上的还能留到什么时候（毫秒）；不会过期 → null */
  until: number | null
  result: Result | null
  followOn: string | null
  apptAt: number | null
  /** 我几时拿到的（毫秒）；不知道 → null */
  takenAt?: number | null
  name?: string
  phone?: string
}
export type Reminder = { leadId: string; kind: 'followup' | 'appt'; at: string | number }
export type RoomData = {
  seats: SeatItem[]
  mySeat: number | null
  /** 自己的名字（在办公室里走时头上的名牌）；旧服务端没有 */
  myName?: string
  /** 池里还有几条能发给我（坐着才有数） */
  poolCount: number
  /** 手上算名额的几条 / 最多几条 */
  heldCount: number
  maxHeld: number
  mine: MineItem[]
  reminders: Reminder[]
  scene: object | null
  /** 组长设了「旧客户全开」：舞台画完整装修的办公室；否则是基础办公室 */
  legacyFull?: boolean
}

export type LeaderLead = {
  id: string
  project: string
  name: string
  phone: string
  source: string | null
  state: 'pool' | 'held' | 'bin'
  result: Result | null
  holder: string | null
  holderName: string | null
  assigned: boolean
  receivedAt: number | null
  /** 最近一次进池子的时间（没有就是 receivedAt） */
  pooledAt?: number | null
  claimedAt: number | null
  resultAt: number | null
  followOn: string | null
  apptAt: number | null
  notInterested: number
}
export type LeaderData = {
  leads: LeaderLead[]
  seats: { seat: number; uid: string | null; name: string | null }[]
  members: LeaderMember[]
  views: { leadId: string; name: string; at: number | null }[]
  /** 坐着的人今天（马来西亚日期）拿了几个、记了几个 */
  counts?: Record<string, DayCount>
  scene?: object | null
  legacyFull?: boolean
  code: string | null
}
export type DayCount = { took: number; logged: number }
/** 成员。part time 有期限（毫秒）；过期的 removed 也是 true */
export type LeaderMember = { uid: string; name: string; removed: boolean; parttime?: boolean; expiresAt?: number | null }

export class SalesError extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.name = 'SalesError'
    this.code = code
  }
}

/**
 * invoke 的错 → 短代码。非 2xx 时 supabase-js 给 FunctionsHttpError，
 * context 是那个 Response，body 是 { error: <短代码> }；别的（断网等）→ 'network'。
 */
export async function errorCodeOf(error: unknown): Promise<string> {
  const ctx = (error as { context?: unknown } | null)?.context
  if (typeof Response !== 'undefined' && ctx instanceof Response) {
    try {
      const said = ((await ctx.json()) as { error?: unknown } | null)?.error
      if (typeof said === 'string' && said) return said
    } catch {
      /* body 不是 JSON */
    }
    return 'server'
  }
  return 'network'
}

/** 叫 sales 函数。出错一律抛 SalesError(短代码)；网络 / 没接云端是 'network' / 'offline' */
export async function salesCall<T>(action: string, body: object = {}): Promise<T> {
  if (!supabase) throw new SalesError('offline')
  const { data, error } = await supabase.functions.invoke('sales', { body: { ...body, action } })
  if (error) throw new SalesError(await errorCodeOf(error))
  return data as T
}

/* ------------------------------------------------------------------ *
 * 纯小工具
 * ------------------------------------------------------------------ */

export function resultLabel(r: Result): string {
  switch (r) {
    case 'npu':
      return 'NPU'
    case 'followup':
      return 'FOLLOWUP'
    case 'appt':
      return 'APPT'
    case 'not_interested':
      return 'NOT INTERESTED'
    case 'others':
      return 'OTHERS'
  }
}

/** 等了多久：跟着界面语言（英文界面不再冒出「1 小时」） */
export function ageText(min: number): string {
  const m = Math.max(0, Math.floor(min))
  if (m < 1) return pick('刚刚', 'just now')
  if (m < 60) return pick(`${m} 分钟`, `${m} min`)
  if (m < 1440) {
    const h = Math.floor(m / 60)
    return pick(`${h} 小时`, `${h} h`)
  }
  const d = Math.floor(m / 1440)
  return pick(`${d} 天`, d === 1 ? '1 day' : `${d} days`)
}

/** 「多久以前」：中文是「3 小时前」，英文是「3 h ago」 */
export function agoText(min: number): string {
  const a = ageText(min)
  return pick(`${a}前`, `${a} ago`)
}

const MYT = 8 * 3600_000
const DAY = 86400_000
const mytDate = (ms: number) => new Date(ms + MYT).toISOString().slice(0, 10)

/** FOLLOWUP / OTHERS 的跟进日：今天起第 3 天（马来西亚日历）。和服务端一样，不让选 */
export function followDay(now: number): string {
  return mytDate(now + 3 * DAY)
}

export function telHref(phone: string): string {
  return `tel:${String(phone ?? '').replace(/\D/g, '')}`
}

/** 约见的日期 + 时间（都按马来西亚时间）→ 毫秒；缺一个 → null */
export function apptAtMs(date: string, time: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null
  const t = Date.parse(`${date}T${time}:00+08:00`)
  return Number.isFinite(t) ? t : null
}

/** 点 APPT 时先填好的日期时间：马来西亚时间，现在往后凑到下一个整 15 分钟 */
export function apptDefault(now: number): { date: string; time: string } {
  const step = 15 * 60_000
  const iso = new Date(Math.ceil((now + 1) / step) * step + MYT).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}

/** 「拿到」时间：MM-DD HH:mm（马来西亚时间） */
export function takenText(ms: number): string {
  return new Date(ms + MYT).toISOString().slice(5, 16).replace('T', ' ')
}

/** 短代码 → 人话 */
export function salesErrorText(code: string): string {
  const zh: Record<string, string> = {
    taken: '被抢走了',
    full: '你手上已经有 15 个，先报结果或放回',
    empty: '池子里没有能给你的号码了',
    locked: '已经有其他 agent 约到了，不能再更新',
    'not-seated': '要先坐下',
    'leader-no-seat': '领导只管，不坐椅子',
    'not-member': '你已经不是这间办公室的成员',
    expired: '这个 link 已经过期，请找组长要新的',
    'bad-link': '这个 link 不对，请找组长要新的',
    'bad-expiry': '期限要在今天之后、90 天之内',
    'bad-code': '这个 code 不对',
    'need-name': '要填一个名字',
    'need-time': '要填一个还没过去的约见时间',
    'need-note': 'OTHERS 要写一句备注',
    'bad-result': '这个结果不对',
    'in-bin': '这条在垃圾桶里，先恢复',
    exists: '这个号码已经有了',
    'bad-phone': '号码不对',
    'not-leader': '只有组长能这样',
    'not-holder': '这条不在你手上',
    'not-held': '这条已经不在手上了',
    'not-bin': '这条不在垃圾桶里',
    'no-lead': '找不到这条顾客',
    auth: '请先登录',
    offline: '没有连上云端',
    network: '网络不通，再试一次',
    server: '服务出错了，等一下再试',
  }
  const en: Record<string, string> = {
    taken: 'Someone got it first',
    full: 'You already hold 15. Record a result or put one back.',
    empty: 'No numbers left in the pool for you',
    locked: 'Another agent already booked an appointment. You cannot update it.',
    'not-seated': 'Sit down first',
    'leader-no-seat': 'Leaders manage, they do not take a seat',
    'not-member': 'You are no longer a member of this office',
    expired: 'This link has expired. Ask your leader for a new one.',
    'bad-link': 'This link is not valid. Ask your leader for a new one.',
    'bad-expiry': 'The end date must be after today and within 90 days',
    'bad-code': 'That code is wrong',
    'need-name': 'Enter a name',
    'need-time': 'Enter an appointment time in the future',
    'need-note': 'OTHERS needs a note',
    'bad-result': 'Not a valid result',
    'in-bin': 'It is in the bin, restore it first',
    exists: 'That number is already in',
    'bad-phone': 'Bad phone number',
    network: 'No connection, try again',
    server: 'Server error, try again later',
  }
  const zhText = zh[code]
  if (!zhText) return pick(`出错了（${code}）`, `Something went wrong (${code})`)
  return pick(zhText, en[code] ?? zhText)
}

/* ------------------------------------------------------------------ *
 * 连接办公室电脑（office-register）
 *
 * 钥匙只回这一次：调用方拿到就放在组件自己的 state 里给人抄，
 * 不进 localStorage、不进任何 store。
 * ------------------------------------------------------------------ */
export type RegisterResult = { ok: true; key: string } | { ok: false; reason: 'has-office' | 'error' }

export async function registerOffice(): Promise<RegisterResult> {
  if (!supabase) return { ok: false, reason: 'error' }
  try {
    const { data, error } = await supabase.functions.invoke('office-register', { body: {} })
    if (error) {
      return { ok: false, reason: (await errorCodeOf(error)) === 'has-office' ? 'has-office' : 'error' }
    }
    const key = (data as { key?: unknown } | null)?.key
    return typeof key === 'string' && key ? { ok: true, key } : { ok: false, reason: 'error' }
  } catch {
    return { ok: false, reason: 'error' }
  }
}

/** 地址是不是组长页的深链（办公室页面链到 <appUrl>/#/sales-leader） */
export function isSalesLeaderHash(hash: string): boolean {
  return /^#\/?sales-leader\/?$/.test(hash)
}

/** #/sales-leader 落到哪：我当组长的那间的组长屏；没有就办公室列表 */
export function leaderLinkRoute(
  offices: OfficeItem[] | null,
): { name: 'salesLeader'; officeId: string } | { name: 'offices' } {
  const own = offices?.find((o) => o.role === 'leader')
  return own ? { name: 'salesLeader', officeId: own.id } : { name: 'offices' }
}

/** 分配选项：组长自己排第一，再是没被移出的成员 */
export function assignOptions(
  members: { uid: string; name: string; removed: boolean }[],
  selfUid: string | null,
  selfLabel: string,
): { uid: string; name: string }[] {
  const out: { uid: string; name: string }[] = []
  if (selfUid) out.push({ uid: selfUid, name: selfLabel })
  for (const m of members) if (!m.removed && m.uid !== selfUid) out.push({ uid: m.uid, name: m.name })
  return out
}

/** 组长屏头上的名字：`Ali · 拿3 记2`（没有数就只是名字） */
export function countLabel(name: string, c: DayCount | undefined, en = false): string {
  if (!c) return name
  return en ? `${name} · took ${c.took} · logged ${c.logged}` : `${name} · 拿${c.took} 记${c.logged}`
}

/** 组长那一屏的座位 → 舞台的座位：名字带上今天的数 */
export function leaderSeats(
  seats: LeaderData['seats'],
  counts: LeaderData['counts'],
  en = false,
): SeatItem[] {
  return seats.map((s) => ({
    seat: s.seat,
    name: s.name === null ? null : countLabel(s.name, s.uid ? counts?.[s.uid] : undefined, en),
    me: false,
  }))
}

/** 池子里的数变多了（来了新顾客）；第一轮（prev = null）不算 */
export function poolGrew(prev: number | null, now: number): boolean {
  return prev !== null && now > prev
}

/** 状态的人话 */
export function statusLabel(s: MineStatus): string {
  if (s === 'held') return pick('在我手上', 'With me')
  if (s === 'back') return pick('已回池，可继续跟进', 'Back in pool, you can still follow up')
  return pick('已有其他 agent 约到了', 'Another agent booked it')
}

/** 下载用的表：第一行表头，一条一行（号码只在坐着的时候有） */
export function exportRows(items: MineItem[]): string[][] {
  const head = [
    pick('名字', 'Name'),
    pick('电话', 'Phone'),
    pick('项目', 'Project'),
    pick('结果', 'Result'),
    pick('跟进日期', 'Follow-up date'),
    pick('约见时间', 'Appointment'),
    pick('状态', 'Status'),
  ]
  const appt = (ms: number | null) =>
    ms === null
      ? ''
      : new Date(ms + MYT).toISOString().slice(0, 16).replace('T', ' ')
  return [
    head,
    ...items.map((m) => [
      m.name ?? '',
      m.phone ?? '',
      m.project,
      m.result ? resultLabel(m.result) : '',
      m.followOn ?? '',
      appt(m.apptAt),
      statusLabel(m.status),
    ]),
  ]
}

/** 下载的文件名：leads-2026-12-04.xlsx（一条的：带上名字） */
export function exportFileName(now: number, one?: MineItem): string {
  const day = mytDate(now)
  if (!one) return `leads-${day}.xlsx`
  const who = (one.name || one.project || 'lead').replace(/[\/:*?"<>|\s]+/g, '_').slice(0, 30)
  return `lead-${who}-${day}.xlsx`
}

/* ------------------------------------------------------------------ *
 * Part time：组长发的临时 link（<app>/#/pt/<token>），点开就登录
 * ------------------------------------------------------------------ */

/** 地址里的 part time link → token；不是 → null */
export function ptTokenOf(hash: string): string | null {
  const m = /^#\/?pt\/([A-Za-z0-9_-]{20,100})\/?$/.exec(hash)
  return m ? m[1] : null
}

/** 组长要发出去的那条 link（跟着现在这个 App 的地址走） */
export function ptLinkUrl(token: string, href: string): string {
  const u = new URL(href)
  u.hash = `/pt/${token}`
  u.search = ''
  return u.toString()
}

/** 登录的这个人是不是 part time：是 → 他那间办公室的 id */
export function ptOfficeOf(user: { app_metadata?: Record<string, unknown> } | null | undefined): string | null {
  const v = user?.app_metadata?.sales_parttime
  return typeof v === 'string' && v ? v : null
}

/** 期限的选项：今天结束（马来西亚时间 23:59）/ 3 天 / 7 天 / 30 天，都是到那天的 23:59 */
export function ptExpiryChoices(now: number): { key: string; days: number; at: number }[] {
  return [0, 3, 7, 30].map((days) => ({ key: String(days), days, at: endOfMytDay(now + days * DAY) }))
}

/** 选的日期（YYYY-MM-DD，马来西亚）那一天的 23:59:59 → 毫秒；不是日期 → null */
export function ptExpiryOfDate(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const t = Date.parse(`${date}T23:59:59+08:00`)
  return Number.isFinite(t) ? t : null
}

function endOfMytDay(ms: number): number {
  return Date.parse(`${mytDate(ms)}T23:59:59+08:00`)
}

/** 点 link 登录：把 token 换成登录，装进 supabase。错 → SalesError（bad-link / expired / network …） */
export async function ptLogin(token: string): Promise<string> {
  if (!supabase) throw new SalesError('offline')
  const { data, error } = await supabase.functions.invoke('sales-pt', { body: { token } })
  if (error) throw new SalesError(await errorCodeOf(error))
  const d = data as { officeId?: string; access_token?: string; refresh_token?: string } | null
  if (!d?.officeId || !d.access_token || !d.refresh_token) throw new SalesError('server')
  const { error: e } = await supabase.auth.setSession({ access_token: d.access_token, refresh_token: d.refresh_token })
  if (e) throw new SalesError('server')
  return d.officeId
}
