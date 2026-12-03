import { describe, expect, it } from 'vitest'
import {
  CLAIM_MS,
  FOLLOWUP_MS,
  NPU_MS,
  applyResult,
  mytDate,
  normalizePhone,
  releasePatch,
  seatExpired,
  sweepLead,
  type Lead,
} from '../supabase/functions/_shared/sales'

/* 销售部的纯规则：电话归一、计时过期、结果流转、座位挂机。 */

const T0 = Date.UTC(2026, 11, 2, 3, 0, 0)
const held = (over: Partial<Lead> = {}): Lead => ({
  state: 'held',
  holder: 'agent-1',
  assigned: false,
  result: null,
  claimedAt: T0,
  resultAt: null,
  followOn: null,
  apptAt: null,
  notInterested: 0,
  lastTouch: T0,
  ...over,
})

describe('normalizePhone', () => {
  it('归一成 0 开头', () => {
    expect(normalizePhone('+60 12-345 6789')).toBe('0123456789')
    expect(normalizePhone('60123456789')).toBe('0123456789')
    expect(normalizePhone('0123456789')).toBe('0123456789')
    expect(normalizePhone('123456789')).toBe('0123456789')
  })
  it('太短返回空', () => {
    expect(normalizePhone('12345')).toBe('')
  })
})

describe('mytDate', () => {
  it('按 UTC+8 算日期', () => {
    expect(mytDate(Date.UTC(2026, 11, 2, 15, 30))).toBe('2026-12-02')
    expect(mytDate(Date.UTC(2026, 11, 2, 16, 0))).toBe('2026-12-03')
  })
})

describe('sweepLead', () => {
  it('认领后 2 小时没结果就放回池', () => {
    const l = held()
    expect(sweepLead(l, T0 + CLAIM_MS - 1)).toBeNull()
    const r = sweepLead(l, T0 + CLAIM_MS)
    expect(r?.event).toBe('expired_claim')
    expect(r?.patch.state).toBe('pool')
    expect(r?.patch.holder).toBeNull()
  })
  it('NPU 45 分钟', () => {
    const l = held({ result: 'npu', resultAt: T0 })
    expect(sweepLead(l, T0 + NPU_MS - 1)).toBeNull()
    const r = sweepLead(l, T0 + NPU_MS)
    expect(r?.event).toBe('expired_npu')
    expect(r?.patch.state).toBe('pool')
  })
  it('FOLLOWUP 4 天', () => {
    const l = held({ result: 'followup', resultAt: T0, followOn: '2026-12-05' })
    expect(sweepLead(l, T0 + FOLLOWUP_MS - 1)).toBeNull()
    const r = sweepLead(l, T0 + FOLLOWUP_MS)
    expect(r?.event).toBe('expired_followup')
    expect(r?.patch.state).toBe('pool')
  })
  it('组长自己手上的不按 2 小时收；报了 NPU 照常', () => {
    const l = held()
    const leaderUid = l.holder
    expect(sweepLead(l, T0 + CLAIM_MS * 5, { leaderUid })).toBeNull()
    expect(sweepLead(l, T0 + CLAIM_MS, { leaderUid: 'someone-else' })?.event).toBe('expired_claim')
    expect(sweepLead(held({ result: 'npu', resultAt: T0 }), T0 + NPU_MS, { leaderUid })?.event).toBe('expired_npu')
  })
  it('APPT / OTHERS 不过期，bin / pool 不动', () => {
    const day30 = 30 * 86400_000
    expect(sweepLead(held({ result: 'appt', resultAt: T0, apptAt: T0 + 1 }), T0 + day30)).toBeNull()
    expect(sweepLead(held({ result: 'others', resultAt: T0 }), T0 + day30)).toBeNull()
    expect(sweepLead(held({ state: 'bin', holder: null }), T0 + day30)).toBeNull()
    expect(sweepLead(held({ state: 'pool', holder: null }), T0 + day30)).toBeNull()
  })
})

describe('applyResult', () => {
  it('缺资料', () => {
    expect(applyResult(held(), 'followup', {}, T0)).toEqual({ error: 'need-date' })
    expect(applyResult(held(), 'appt', {}, T0)).toEqual({ error: 'need-time' })
    expect(applyResult(held(), 'others', { note: '  ' }, T0)).toEqual({ error: 'need-note' })
    expect(applyResult(held(), 'others', {}, T0)).toEqual({ error: 'need-note' })
  })
  it('不在手上的单不能报结果', () => {
    expect(applyResult(held({ state: 'pool', holder: null }), 'npu', {}, T0)).toEqual({ error: 'not-held' })
    expect(applyResult(held({ state: 'bin', holder: null }), 'npu', {}, T0)).toEqual({ error: 'not-held' })
  })
  it('FOLLOWUP 日期窗口（马来西亚时间）', () => {
    const now = Date.UTC(2026, 11, 2, 15, 30) // 12-02 23:30 MYT
    expect(applyResult(held(), 'followup', { followOn: '2026-12-06' }, now)).toHaveProperty('patch')
    expect(applyResult(held(), 'followup', { followOn: '2026-12-07' }, now)).toEqual({ error: 'date-too-far' })
    expect(applyResult(held(), 'followup', { followOn: '2026-12-02' }, now)).toHaveProperty('patch')
    expect(applyResult(held(), 'followup', { followOn: '2026-12-01' }, now)).toEqual({ error: 'need-date' })
    expect(applyResult(held(), 'followup', { followOn: 'tomorrow' }, now)).toEqual({ error: 'need-date' })
  })
  it('新的 FOLLOWUP 重新计时', () => {
    const l = held({ result: 'followup', resultAt: T0, followOn: '2026-12-04' })
    const now = T0 + 3 * 86400_000
    const r = applyResult(l, 'followup', { followOn: '2026-12-07' }, now)
    expect('patch' in r && r.patch.resultAt).toBe(now)
    expect('patch' in r && r.patch.followOn).toBe('2026-12-07')
  })
  it('NPU / APPT / OTHERS 写进结果', () => {
    const n = applyResult(held(), 'npu', {}, T0 + 5)
    expect(n).toEqual({ patch: expect.objectContaining({ result: 'npu', resultAt: T0 + 5 }) })
    const a = applyResult(held(), 'appt', { apptAt: T0 + 9 }, T0 + 5)
    expect(a).toEqual({ patch: expect.objectContaining({ result: 'appt', apptAt: T0 + 9, resultAt: T0 + 5 }) })
    const o = applyResult(held(), 'others', { note: 'x' }, T0 + 5)
    expect(o).toEqual({ patch: expect.objectContaining({ result: 'others', resultAt: T0 + 5 }) })
  })
  it('换结果要清掉别的结果留下的字段', () => {
    const appt = held({ result: 'appt', resultAt: T0, apptAt: T0 + 9 })
    const toNpu = applyResult(appt, 'npu', {}, T0 + 5)
    expect(toNpu).toEqual({ patch: expect.objectContaining({ apptAt: null, followOn: null }) })
    const toFu = applyResult(appt, 'followup', { followOn: '2026-12-04' }, T0 + 5)
    expect(toFu).toEqual({ patch: expect.objectContaining({ apptAt: null, followOn: '2026-12-04' }) })
    const fu = held({ result: 'followup', resultAt: T0, followOn: '2026-12-04' })
    const toAppt = applyResult(fu, 'appt', { apptAt: T0 + 9 }, T0 + 5)
    expect(toAppt).toEqual({ patch: expect.objectContaining({ followOn: null, apptAt: T0 + 9 }) })
  })
  it('OTHERS 的 note 不是字符串 → need-note', () => {
    expect(applyResult(held(), 'others', { note: 5 as unknown as string }, T0)).toEqual({ error: 'need-note' })
  })
  it('NOT INTERESTED：第一次回池，第二次进垃圾桶', () => {
    const first = applyResult(held(), 'not_interested', {}, T0)
    expect(first).toEqual({
      patch: expect.objectContaining({ state: 'pool', holder: null, notInterested: 1 }),
    })
    const second = applyResult(held({ notInterested: 1 }), 'not_interested', {}, T0)
    expect(second).toEqual({
      patch: expect.objectContaining({ state: 'bin', holder: null, notInterested: 2 }),
    })
  })
})

describe('releasePatch', () => {
  it('清干净', () => {
    expect(releasePatch()).toEqual({
      state: 'pool',
      holder: null,
      assigned: false,
      result: null,
      claimedAt: null,
      resultAt: null,
      followOn: null,
      apptAt: null,
    })
  })
})

describe('seatExpired', () => {
  const now = T0
  it('15 分钟没动 → idle；2 分钟没心跳 → offline；都新 → null', () => {
    expect(seatExpired({ lastSeen: now, lastActive: now - 15 * 60_000 }, now)).toBe('idle')
    expect(seatExpired({ lastSeen: now - 2 * 60_000, lastActive: now }, now)).toBe('offline')
    expect(seatExpired({ lastSeen: now, lastActive: now }, now)).toBeNull()
    expect(seatExpired({ lastSeen: now - 60_000, lastActive: now - 14 * 60_000 }, now)).toBeNull()
  })

  it('打电话中（callUntil 还没到）不收；过了照平常规则', () => {
    const quiet = { lastSeen: now - 30 * 60_000, lastActive: now - 30 * 60_000 }
    expect(seatExpired({ ...quiet, callUntil: now + 60_000 }, now)).toBeNull()
    expect(seatExpired({ ...quiet, callUntil: now }, now)).toBe('offline')
    expect(seatExpired({ ...quiet, callUntil: null }, now)).toBe('offline')
  })
})
