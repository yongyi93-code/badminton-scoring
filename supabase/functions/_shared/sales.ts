/* ------------------------------------------------------------------ *
 * 销售部的纯规则（不碰数据库）：客户线索（lead）怎么认领、什么时候过期、
 * 报了结果之后会变成什么。之后的 Edge Function 直接 import 这个文件。
 *
 *   6 个座位，每人手上最多 15 条（池子由系统按顺序发：Meta 新来的先发）。
 *   拿到后 30 分钟内要报结果，不然放回池。NPU（没人接）马上放回池；
 *   FOLLOWUP / OTHERS 留在手上，从拿到那一刻起满 3 天就放回池（再报一次也不重新计时）；
 *   APPT（约了）不过期，而且锁住：别的拿过这条的人不能再报。
 *   NOT INTERESTED：第一次放回池，第二次进垃圾桶（bin）。
 *   拿过的人（sales_lead_agents）放回池之后照样看得到、可以继续报结果 ——
 *   只改他自己那一行，不改线索本身；只有 APPT 会把线索拿到自己手上锁住。
 *   座位：15 分钟没动 = idle，2 分钟没心跳 = offline。
 *
 * 和 office.ts 一样不 import 任何东西：vitest 直接载它，Deno 直接部署它。
 * 时间都是毫秒（epoch ms）；日期按马来西亚时间（UTC+8，没有夏令时）算。
 * ------------------------------------------------------------------ */

export const SEATS = 6
export const MAX_HELD = 15

export const CLAIM_MS = 30 * 60_000
/** 旧版本留下的、还在手上的 NPU（现在报 NPU 马上回池） */
export const NPU_MS = 45 * 60_000
/** FOLLOWUP / OTHERS 留在手上多久：从拿到那一刻起算，再报不续 */
export const FOLLOWUP_MS = 3 * 86400_000
export const IDLE_MS = 15 * 60_000
export const OFFLINE_MS = 2 * 60_000
/** 点了号码打电话：座位保留这么久（App 在后台，没有心跳） */
export const CALL_MS = 45 * 60_000
export const PURGE_MS = 90 * 86400_000
export const UNCLAIMED_ALERT_MS = 30 * 60_000

export type Result = 'npu' | 'followup' | 'appt' | 'not_interested' | 'others'

export type Lead = {
  state: 'pool' | 'held' | 'bin'
  holder: string | null
  assigned: boolean
  result: Result | null
  claimedAt: number | null
  resultAt: number | null
  /** YYYY-MM-DD（马来西亚时间） */
  followOn: string | null
  apptAt: number | null
  notInterested: number
  lastTouch: number
}

const MYT = 8 * 3600_000
const DAY = 86400_000
/** FOLLOWUP / OTHERS：跟进日是今天起第 3 天，也留在手上 3 天 */
export const MAX_FOLLOW_DAYS = 3

/** 马来西亚的日期 YYYY-MM-DD */
export function mytDate(ms: number): string {
  return new Date(ms + MYT).toISOString().slice(0, 10)
}

/** 只留数字；60 开头换成 0；9–10 位不是 0 开头的补 0；少于 9 位 → '' */
export function normalizePhone(raw: string): string {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('60')) d = '0' + d.slice(2)
  if (d.length < 9) return ''
  if (!d.startsWith('0') && d.length <= 10) d = '0' + d
  return d
}

export function releasePatch(): Partial<Lead> {
  return {
    state: 'pool',
    holder: null,
    assigned: false,
    result: null,
    claimedAt: null,
    resultAt: null,
    followOn: null,
    apptAt: null,
  }
}

/**
 * 这条线索现在该不该放回池。该 → 要写的 patch + 事件名；不该 → null
 *
 * leaderUid：办公室组长。组长自己手上的线索不受「30 分钟没报结果」限制
 * （老板定的）；报了 NPU / FOLLOWUP 之后的计时照常。
 */
export function sweepLead(
  l: Lead,
  now: number,
  opts: { leaderUid?: string | null } = {},
): { patch: Partial<Lead>; event: 'expired_claim' | 'expired_npu' | 'expired_followup' } | null {
  if (l.state !== 'held') return null
  if (l.result === null) {
    if (opts.leaderUid && l.holder === opts.leaderUid) return null
    if (l.claimedAt !== null && now - l.claimedAt >= CLAIM_MS) {
      return { patch: releasePatch(), event: 'expired_claim' }
    }
    return null
  }
  if (l.resultAt === null) return null
  if (l.result === 'npu' && now - l.resultAt >= NPU_MS) {
    return { patch: releasePatch(), event: 'expired_npu' }
  }
  const ends = followupEnds(l)
  if (ends !== null && now >= ends) {
    return { patch: releasePatch(), event: 'expired_followup' }
  }
  return null
}

/**
 * 报了 FOLLOWUP / OTHERS、还在手上的：什么时候放回池（不是这两种 → null）。
 * 从拿到那一刻（claimedAt）起满 3 天，中间再报几次都不续；
 * 没有 claimedAt 的旧数据才从报结果那一刻算。
 */
export function followupEnds(l: Lead): number | null {
  if (l.result !== 'followup' && l.result !== 'others') return null
  const from = l.claimedAt ?? l.resultAt
  return from === null ? null : from + FOLLOWUP_MS
}

type ResultInput = { note?: string; apptAt?: number }
type ResultError = 'need-time' | 'need-note' | 'not-held'
/** 一个人自己那一行（sales_lead_agents）记的：他最近报的结果 */
export type Mark = { result: Result; resultAt: number; followOn: string | null; apptAt: number | null }

/** FOLLOWUP / OTHERS 的跟进日：今天起第 3 天（马来西亚日历）—— 不让选，固定 3 天 */
export function followDay(now: number): string {
  return mytDate(now + MAX_FOLLOW_DAYS * DAY)
}

/**
 * 只检查报的东西对不对（不管线索在谁手上）。
 * FOLLOWUP / OTHERS 一样的规矩：跟进日固定是今天起第 3 天（客户端传的日期不看），
 * 那天提醒；在手上的留 3 天。OTHERS 还要写一句备注。
 */
export function checkResult(r: Result, input: ResultInput, now: number): { mark: Mark } | { error: ResultError } {
  switch (r) {
    case 'followup':
      return { mark: { result: r, resultAt: now, followOn: followDay(now), apptAt: null } }
    case 'appt':
      if (typeof input.apptAt !== 'number' || !Number.isFinite(input.apptAt)) return { error: 'need-time' }
      return { mark: { result: r, resultAt: now, followOn: null, apptAt: input.apptAt } }
    case 'others':
      if (typeof input.note !== 'string' || !input.note.trim()) return { error: 'need-note' }
      return { mark: { result: r, resultAt: now, followOn: followDay(now), apptAt: null } }
    default:
      return { mark: { result: r, resultAt: now, followOn: null, apptAt: null } }
  }
}

/** 已经有人约到了（APPT，在那人手上）：别的拿过的人不能再报 */
export function isLocked(l: Pick<Lead, 'state' | 'result'>): boolean {
  return l.state === 'held' && l.result === 'appt'
}

/**
 * 持有人报结果 → 线索本身改成什么，加上他自己那一行记什么。
 * NPU 马上放回池；NOT INTERESTED 第一次放回池、第二次进垃圾桶；
 * 其他的留在手上（FOLLOWUP / OTHERS 3 天，APPT 一直）。
 */
export function applyResult(
  l: Lead,
  r: Result,
  input: ResultInput,
  now: number,
): { patch: Partial<Lead>; mark: Mark } | { error: ResultError } {
  if (l.state !== 'held') return { error: 'not-held' }
  const c = checkResult(r, input, now)
  if ('error' in c) return c
  const { mark } = c
  if (r === 'npu') return { mark, patch: { ...releasePatch(), lastTouch: now } }
  if (r === 'not_interested') {
    const n = l.notInterested + 1
    return { mark, patch: { ...releasePatch(), state: n >= 2 ? 'bin' : 'pool', notInterested: n, lastTouch: now } }
  }
  return { mark, patch: { result: r, resultAt: now, followOn: mark.followOn, apptAt: mark.apptAt, lastTouch: now } }
}

/**
 * 座位：正在打电话（callUntil 还没到）就不收；不然先看心跳（offline），再看有没有动过（idle）。
 * 电话打完 callUntil 过了，还没回来的照平常规则收（心跳早就停了 → offline）。
 */
export function seatExpired(
  s: { lastSeen: number; lastActive: number; callUntil?: number | null },
  now: number,
): 'idle' | 'offline' | null {
  if (s.callUntil != null && now < s.callUntil) return null
  if (now - s.lastSeen >= OFFLINE_MS) return 'offline'
  if (now - s.lastActive >= IDLE_MS) return 'idle'
  return null
}

/**
 * 这条线索现在该不该提醒持有人：
 *   跟进（FOLLOWUP / OTHERS）的日期是今天（马来西亚）或更早 → 'followup'
 *   约看房（appt）还没到、且在接下来 24 小时内 → 'appt'
 * room（给 agent 看）和 sales-office 的 tick（推送）用同一份定义。
 */
export function dueReminder(l: Lead, now: number): 'followup' | 'appt' | null {
  if ((l.result === 'followup' || l.result === 'others') && l.followOn && l.followOn <= mytDate(now)) return 'followup'
  if (l.result === 'appt' && l.apptAt !== null && l.apptAt >= now && l.apptAt - now <= 86400_000) return 'appt'
  return null
}
