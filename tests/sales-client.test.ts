import { describe, expect, it } from 'vitest'
import { setLang } from '@/lib/i18n'
import {
  ageText,
  agoText,
  apptAtMs,
  followOnChoices,
  resultLabel,
  salesErrorText,
  telHref,
} from '@/lib/sales'

describe('sales client helpers', () => {
  it('followOnChoices: today and the next 4 dates in MYT (same range the server accepts)', () => {
    const now = new Date('2026-12-02T23:30:00+08:00').getTime()
    expect(followOnChoices(now)).toEqual(['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])
  })

  it('followOnChoices: uses the MYT day, not the UTC day', () => {
    /* 00:30 MYT on the 3rd is still the 2nd in UTC */
    const now = new Date('2026-12-03T00:30:00+08:00').getTime()
    expect(followOnChoices(now)[0]).toBe('2026-12-03')
  })

  it('ageText (Chinese UI)', () => {
    expect(ageText(0)).toBe('刚刚')
    expect(ageText(5)).toBe('5 分钟')
    expect(ageText(59)).toBe('59 分钟')
    expect(ageText(60)).toBe('1 小时')
    expect(ageText(120)).toBe('2 小时')
    expect(ageText(1440)).toBe('1 天')
  })

  it('ageText (English UI) has no Chinese in it', () => {
    setLang('en')
    try {
      expect(ageText(0)).toBe('just now')
      expect(ageText(5)).toBe('5 min')
      expect(ageText(60)).toBe('1 h')
      expect(ageText(1440)).toBe('1 day')
      expect(ageText(2880)).toBe('2 days')
      expect(agoText(60)).toBe('1 h ago')
    } finally {
      setLang('zh')
    }
    expect(agoText(60)).toBe('1 小时前')
  })

  it('telHref keeps digits only', () => {
    expect(telHref('+60 12-345 6789')).toBe('tel:60123456789')
  })

  it('resultLabel', () => {
    expect(resultLabel('npu')).toBe('NPU')
    expect(resultLabel('followup')).toBe('FOLLOWUP')
    expect(resultLabel('appt')).toBe('APPT')
    expect(resultLabel('not_interested')).toBe('NOT INTERESTED')
    expect(resultLabel('others')).toBe('OTHERS')
  })

  it('apptAtMs reads date + time as MYT', () => {
    expect(apptAtMs('2026-12-03', '14:30')).toBe(Date.parse('2026-12-03T06:30:00Z'))
    expect(apptAtMs('', '14:30')).toBeNull()
    expect(apptAtMs('2026-12-03', '')).toBeNull()
  })

  it('error codes read in Chinese', () => {
    expect(salesErrorText('taken')).toBe('被抢走了')
    expect(salesErrorText('full')).toBe('你手上已经有 5 个，先处理或放回')
    expect(salesErrorText('not-seated')).toBe('要先坐下')
    expect(salesErrorText('leader-no-seat')).toBe('领导只管，不坐椅子')
    expect(salesErrorText('not-member')).toBe('你已经不是这间办公室的成员')
    expect(salesErrorText('totally-new')).toContain('totally-new')
  })
})

import { isSalesLeaderHash } from '@/lib/sales'
describe('deep link', () => {
  it('recognises #/sales-leader only', () => {
    expect(isSalesLeaderHash('#/sales-leader')).toBe(true)
    expect(isSalesLeaderHash('#sales-leader')).toBe(true)
    expect(isSalesLeaderHash('#/friends')).toBe(false)
    expect(isSalesLeaderHash('')).toBe(false)
  })
})

import { assignOptions, errorCodeOf, leaderLinkRoute } from '@/lib/sales'
describe('fix round 1', () => {
  it('leaderLinkRoute', () => {
    expect(leaderLinkRoute([{ id: 'a', name: '', role: 'agent' }, { id: 'b', name: '', role: 'leader' }])).toEqual({ name: 'salesLeader', officeId: 'b' })
    expect(leaderLinkRoute([{ id: 'a', name: '', role: 'agent' }])).toEqual({ name: 'offices' })
    expect(leaderLinkRoute(null)).toEqual({ name: 'offices' })
  })
  it('assignOptions puts the leader first', () => {
    const m = [{ uid: 'u1', name: 'A', removed: false }, { uid: 'u2', name: 'B', removed: true }]
    expect(assignOptions(m, 'L', '我自己')).toEqual([{ uid: 'L', name: '我自己' }, { uid: 'u1', name: 'A' }])
    expect(assignOptions(m, null, 'x')).toEqual([{ uid: 'u1', name: 'A' }])
  })
  it('errorCodeOf reads FunctionsHttpError.context (a Response)', async () => {
    const http = { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error: 'taken' }), { status: 409 }) }
    expect(await errorCodeOf(http)).toBe('taken')
    expect(await errorCodeOf({ context: new Response('<html>', { status: 502 }) })).toBe('server')
    expect(await errorCodeOf(new Error('Failed to fetch'))).toBe('network')
  })
})

describe('final fix wave helpers', () => {
  it('countLabel / leaderSeats put today’s numbers over the head', async () => {
    const { countLabel, leaderSeats } = await import('@/lib/sales')
    expect(countLabel('Ali', { took: 3, logged: 2 })).toBe('Ali · 拿3 记2')
    expect(countLabel('Ali', undefined)).toBe('Ali')
    expect(countLabel('Ali', { took: 1, logged: 0 }, true)).toBe('Ali · took 1 · logged 0')
    const seats = [
      { seat: 1, uid: 'u1', name: 'Ali' },
      { seat: 2, uid: null, name: null },
      { seat: 3, uid: 'u3', name: 'Bee' },
    ]
    expect(leaderSeats(seats, { u1: { took: 3, logged: 2 } })).toEqual([
      { seat: 1, name: 'Ali · 拿3 记2', me: false },
      { seat: 2, name: null, me: false },
      { seat: 3, name: 'Bee', me: false },
    ])
  })

  it('newPoolIds: nothing on the first poll, then only new ids', async () => {
    const { newPoolIds } = await import('@/lib/sales')
    const pool = [
      { id: 'a', project: '', ageMin: 0 },
      { id: 'b', project: '', ageMin: 0 },
    ]
    expect(newPoolIds(null, pool)).toEqual([])
    expect(newPoolIds(new Set(['a']), pool)).toEqual(['b'])
    expect(newPoolIds(new Set(['a', 'b']), pool)).toEqual([])
  })
})
