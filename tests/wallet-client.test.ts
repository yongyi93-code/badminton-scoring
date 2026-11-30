import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Match } from '@/types'

const settle = vi.hoisted(() => vi.fn())
const fetchBalance = vi.hoisted(() => vi.fn())
const fetchMyEntries = vi.hoisted(() => vi.fn())
vi.mock('@/lib/wallet', async (orig) => ({
  ...(await orig<typeof import('@/lib/wallet')>()),
  settleMatch: settle,
  fetchBalance,
  fetchMyEntries,
}))

import { unsettledMatchIds } from '@/lib/wallet'
import { useApp } from '@/store/useApp'
import { startWallet, stopWallet, walletStore } from '@/store/useWallet'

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

describe('重新打开和删除', () => {
  beforeEach(() => {
    settle.mockClear()
    useApp.getState().resetAll()
  })

  it('重新打开一场打完的比赛要叫结算', () => {
    const m = useApp.getState().addMatch({ ...match(), id: undefined } as never)
    settle.mockClear()
    useApp.getState().updateMatch(m.id, { status: 'playing' })
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('重新打开后再删，也要叫结算', () => {
    const m = useApp.getState().addMatch({ ...match(), id: undefined } as never)
    useApp.getState().updateMatch(m.id, { status: 'playing' })
    settle.mockClear()
    useApp.getState().deleteMatch(m.id)
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('删整个球局：每场记过账的都叫，排队中的不叫', () => {
    const a = useApp.getState().addMatch({ ...match({ sessionId: 'sx' }), id: undefined } as never)
    useApp.getState().addMatch({
      ...match({ sessionId: 'sx', status: 'queued', endedAt: undefined }),
      id: undefined,
    } as never)
    settle.mockClear()
    useApp.getState().deleteSession('sx')
    expect(settle.mock.calls).toEqual([[a.id]])
  })
})

describe('钱包启动', () => {
  beforeEach(() => {
    stopWallet()
    settle.mockReset()
    fetchBalance.mockReset()
    fetchMyEntries.mockReset()
    useApp.getState().resetAll()
  })

  it('同一个账号反复进来，只补结一次', async () => {
    fetchBalance.mockResolvedValue(10)
    fetchMyEntries.mockResolvedValue({ refs: new Set(), firstAt: 0 })
    const p = useApp.getState().addPlayer('我', 'M')
    useApp.getState().claimPlayer(p.id, 'u1')
    useApp.getState().addMatch({ ...match({ teamA: [p.id, 'p2'] }), id: undefined } as never)
    settle.mockClear()
    await Promise.all([startWallet('u1'), startWallet('u1')])
    await startWallet('u1')
    expect(fetchMyEntries).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledTimes(1)
  })

  it('换账号：旧余额清掉；慢返回的旧账号余额不写进来', async () => {
    let release: (n: number) => void = () => {}
    fetchBalance.mockReturnValueOnce(new Promise<number>((r) => (release = r)))
    fetchMyEntries.mockResolvedValue({ refs: new Set(), firstAt: null })
    const first = startWallet('u1')
    stopWallet()
    fetchBalance.mockResolvedValueOnce(7)
    await startWallet('u2')
    expect(walletStore.getState().balance).toBe(7)
    release(999)
    await first
    expect(walletStore.getState()).toMatchObject({ uid: 'u2', balance: 7 })
  })

  it('补结到一半换了账号，后面的不再叫', async () => {
    fetchBalance.mockResolvedValue(1)
    fetchMyEntries.mockResolvedValue({ refs: new Set(), firstAt: 0 })
    const p = useApp.getState().addPlayer('我', 'M')
    useApp.getState().claimPlayer(p.id, 'u1')
    for (let i = 0; i < 3; i++)
      useApp.getState().addMatch({ ...match({ teamA: [p.id, 'p2'], endedAt: 2000 + i }), id: undefined } as never)
    settle.mockReset()
    settle.mockImplementation(async () => stopWallet())
    await startWallet('u1')
    expect(settle).toHaveBeenCalledTimes(1)
  })
})
