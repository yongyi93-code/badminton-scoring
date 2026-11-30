import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Match } from '@/types'

const settle = vi.hoisted(() => vi.fn())
vi.mock('@/lib/wallet', async (orig) => ({
  ...(await orig<typeof import('@/lib/wallet')>()),
  settleMatch: settle,
}))

import { unsettledMatchIds } from '@/lib/wallet'
import { useApp } from '@/store/useApp'

const match = (patch: Partial<Match> = {}): Match => ({
  id: 'm1',
  sessionId: 's1',
  courtIndex: 0,
  type: 'doubles',
  teamA: ['p1', 'p2'],
  teamB: ['p3', 'p4'],
  games: [{ a: 21, b: 10, points: null, serveInit: null }],
  status: 'done',
  seq: 1,
  endedAt: 2000,
  ...patch,
})

describe('补结：哪些比赛还没记账', () => {
  const mine = new Set(['p1'])

  it('只挑我的球员打的、打完分出胜负、不早于 startAt、账上还没有的', () => {
    const ms = [
      match({ id: 'a' }),
      match({ id: 'old', endedAt: 500 }),
      match({ id: 'others', teamA: ['p8', 'p9'], teamB: ['p3', 'p4'] }),
      match({ id: 'playing', status: 'playing' }),
      match({ id: 'voided', voidedAt: 3000 }),
      match({ id: 'draw', games: [{ a: 10, b: 10, points: null, serveInit: null }] }),
      match({ id: 'booked' }),
    ]
    const refs = new Set(['booked:p1'])
    expect(unsettledMatchIds(ms, mine, refs, 1000)).toEqual(['a'])
  })

  it('新的排在前面', () => {
    const ms = [match({ id: 'x', endedAt: 1500 }), match({ id: 'y', endedAt: 2500 })]
    expect(unsettledMatchIds(ms, mine, new Set(), 1000)).toEqual(['y', 'x'])
  })
})

describe('改比赛时叫结算', () => {
  beforeEach(() => {
    settle.mockClear()
    useApp.getState().resetAll()
  })

  const seed = (patch: Partial<Match>) => {
    const m = useApp.getState().addMatch({ ...match(patch), id: undefined } as never)
    settle.mockClear()
    return m.id
  }

  it('打完一场：叫一次，而且只叫一次', () => {
    const id = seed({ status: 'playing', endedAt: undefined })
    useApp.getState().updateMatch(id, { games: [{ a: 5, b: 3, points: null, serveInit: null }] })
    expect(settle).not.toHaveBeenCalled()
    useApp.getState().updateMatch(id, { status: 'done', endedAt: 3000 })
    useApp.getState().updateMatch(id, { recordedBy: 'p1' })
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith(id)
  })

  it('作废：叫一次；恢复：再叫一次', () => {
    const id = seed({})
    useApp.getState().updateMatch(id, { voidedAt: 5000, voidedBy: 'u1' })
    expect(settle).toHaveBeenCalledTimes(1)
    useApp.getState().updateMatch(id, { voidedAt: undefined, voidedBy: undefined })
    expect(settle).toHaveBeenCalledTimes(2)
  })

  it('删掉一场打完的比赛要叫；删没打完的不叫', () => {
    const done = seed({})
    const queued = seed({ status: 'queued', endedAt: undefined })
    useApp.getState().deleteMatch(queued)
    expect(settle).not.toHaveBeenCalled()
    useApp.getState().deleteMatch(done)
    expect(settle).toHaveBeenCalledTimes(1)
  })
})
