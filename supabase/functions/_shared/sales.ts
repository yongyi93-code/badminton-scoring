/* ------------------------------------------------------------------ *
 * 销售部的纯规则（不碰数据库）：客户线索（lead）怎么认领、什么时候过期、
 * 报了结果之后会变成什么。之后的 Edge Function 直接 import 这个文件。
 *
 *   6 个座位，每人手上最多 5 条。认领后 2 小时内要报结果，不然放回池。
 *   NPU（没人接）45 分钟后放回池；FOLLOWUP（跟进）4 天后放回池，
 *   再报一次 FOLLOWUP 就重新计时；APPT（约了）/ OTHERS（其他）不过期。
 *   NOT INTERESTED：第一次放回池，第二次进垃圾桶（bin）。
 *   座位：15 分钟没动 = idle，2 分钟没心跳 = offline。
 *
 * 和 office.ts 一样不 import 任何东西：vitest 直接载它，Deno 直接部署它。
 * 时间都是毫秒（epoch ms）；日期按马来西亚时间（UTC+8，没有夏令时）算。
 * ------------------------------------------------------------------ */

export const SEATS = 6
export const MAX_HELD = 5

export const CLAIM_MS = 2 * 3600_000
export const NPU_MS = 45 * 60_000
export const FOLLOWUP_MS = 4 * 86400_000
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
/** 跟进日期最远是今天起第 4 天 */
const MAX_FOLLOW_DAYS = 4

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
 * leaderUid：办公室组长。组长自己手上的线索不受「2 小时没报结果」限制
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
  if (l.result === 'followup' && now - l.resultAt >= FOLLOWUP_MS) {
    return { patch: releasePatch(), event: 'expired_followup' }
  }
  return null
}

type ResultInput = { note?: string; followOn?: string; apptAt?: number }
type ResultError = 'need-date' | 'date-too-far' | 'need-time' | 'need-note' | 'not-held'

/**
 * 报结果。跟进日期：今天（含）到今天起第 4 天（含），按马来西亚日历；
 * 不是日期 / 已经过了 → need-date，太远 → date-too-far。
 */
export function applyResult(
  l: Lead,
  r: Result,
  input: ResultInput,
  now: number,
): { patch: Partial<Lead> } | { error: ResultError } {
  if (l.state !== 'held') return { error: 'not-held' }
  switch (r) {
    case 'npu':
      return { patch: { result: 'npu', resultAt: now, followOn: null, apptAt: null, lastTouch: now } }
    case 'followup': {
      const d = input.followOn
      if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { error: 'need-date' }
      const t = Date.parse(d + 'T00:00:00Z')
      if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== d) return { error: 'need-date' }
      const days = Math.round((t - Date.parse(mytDate(now) + 'T00:00:00Z')) / DAY)
      if (days < 0) return { error: 'need-date' }
      if (days > MAX_FOLLOW_DAYS) return { error: 'date-too-far' }
      return { patch: { result: 'followup', resultAt: now, followOn: d, apptAt: null, lastTouch: now } }
    }
    case 'appt':
      if (typeof input.apptAt !== 'number' || !Number.isFinite(input.apptAt)) return { error: 'need-time' }
      return { patch: { result: 'appt', resultAt: now, apptAt: input.apptAt, followOn: null, lastTouch: now } }
    case 'others':
      if (typeof input.note !== 'string' || !input.note.trim()) return { error: 'need-note' }
      return { patch: { result: 'others', resultAt: now, followOn: null, apptAt: null, lastTouch: now } }
    case 'not_interested': {
      const n = l.notInterested + 1
      return {
        patch: { ...releasePatch(), state: n >= 2 ? 'bin' : 'pool', notInterested: n, lastTouch: now },
      }
    }
  }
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
 *   跟进（followup）的日期是今天（马来西亚）或更早 → 'followup'
 *   约看房（appt）还没到、且在接下来 24 小时内 → 'appt'
 * room（给 agent 看）和 sales-office 的 tick（推送）用同一份定义。
 */
export function dueReminder(l: Lead, now: number): 'followup' | 'appt' | null {
  if (l.result === 'followup' && l.followOn && l.followOn <= mytDate(now)) return 'followup'
  if (l.result === 'appt' && l.apptAt !== null && l.apptAt >= now && l.apptAt - now <= 86400_000) return 'appt'
  return null
}
