import { describe, expect, it } from 'vitest'
import {
  ageText,
  apptAtMs,
  followOnChoices,
  resultLabel,
  salesErrorText,
  telHref,
} from '@/lib/sales'

describe('sales client helpers', () => {
  it('followOnChoices: the next 4 dates in MYT', () => {
    const now = new Date('2026-12-02T23:30:00+08:00').getTime()
    expect(followOnChoices(now)).toEqual(['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])
  })

  it('followOnChoices: uses the MYT day, not the UTC day', () => {
    /* 00:30 MYT on the 3rd is still the 2nd in UTC */
    const now = new Date('2026-12-03T00:30:00+08:00').getTime()
    expect(followOnChoices(now)[0]).toBe('2026-12-04')
  })

  it('ageText', () => {
    expect(ageText(0)).toBe('刚刚')
    expect(ageText(5)).toBe('5 分钟')
    expect(ageText(59)).toBe('59 分钟')
    expect(ageText(60)).toBe('1 小时')
    expect(ageText(120)).toBe('2 小时')
    expect(ageText(1440)).toBe('1 天')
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
