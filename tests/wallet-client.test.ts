import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Match } from '@/types'

const settle = vi.hoisted(() => vi.fn())
const claimOpening = vi.hoisted(() => vi.fn())
const fetchBalance = vi.hoisted(() => vi.fn())
const fetchMyEntries = vi.hoisted(() => vi.fn())
const buyFromWallet = vi.hoisted(() => vi.fn())
const fetchOwnedItems = vi.hoisted(() => vi.fn())
/** 服务端 wallet_is_open 说的（默认开张了；关门的用例自己改） */
const gate = vi.hoisted(() => ({ open: 'open' as 'open' | 'closed' | 'unknown' }))
const fetchWalletOpen = vi.hoisted(() => vi.fn(async () => gate.open))
vi.mock('@/lib/wallet', async (orig) => ({
  ...(await orig<typeof import('@/lib/wallet')>()),
  fetchWalletOpen,
  walletOpen: () => gate.open,
  settleMatch: settle,
  claimOpening,
  fetchBalance,
  fetchMyEntries,
  buyFromWallet,
  fetchOwnedItems,
}))

import { unsettledMatchIds } from '@/lib/wallet'
import { useApp } from '@/store/useApp'
import { buyRoute, buyWithWallet, startWallet, stopWallet, walletStore } from '@/store/useWallet'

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
    const refs = new Set(['booked:p1@2000'])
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

/*
 * 球员一被写上 ownerId，就让服务端把它原来的金币记进新主人的钱包
 * （wallet-claim，一次性的；叫多了服务端什么都不写）。
 */
describe('认领球员时叫 wallet-claim', () => {
  beforeEach(() => {
    claimOpening.mockClear()
    useApp.getState().resetAll()
  })

  it('建自己（claimPlayer）：叫一次，带这个球员', () => {
    const p = useApp.getState().addPlayer('阿丽', 'F')
    useApp.getState().claimPlayer(p.id, 'u1')
    expect(claimOpening).toHaveBeenCalledTimes(1)
    expect(claimOpening).toHaveBeenCalledWith(p.id)
  })

  it('换设备后给没主的「我」盖章（adoptMe）：叫一次', () => {
    const p = useApp.getState().addPlayer('阿丽', 'F')
    useApp.getState().setMeId(p.id)
    useApp.getState().adoptMe('u1')
    expect(useApp.getState().players[0].ownerId).toBe('u1')
    expect(claimOpening).toHaveBeenCalledTimes(1)
    expect(claimOpening).toHaveBeenCalledWith(p.id)
  })

  it('adoptMe 认出已经有主的我、或者没登录：不叫', () => {
    const p = useApp.getState().addPlayer('阿丽', 'F')
    useApp.getState().setMeId(p.id)
    useApp.getState().adoptMe(null)
    useApp.setState({ players: [{ ...p, ownerId: 'u1' }] })
    useApp.getState().adoptMe('u1')
    expect(claimOpening).not.toHaveBeenCalled()
  })
})

describe('钱包启动', () => {
  beforeEach(() => {
    gate.open = 'open'
    stopWallet()
    settle.mockReset()
    fetchBalance.mockReset()
    fetchMyEntries.mockReset()
    fetchOwnedItems.mockReset()
    fetchOwnedItems.mockResolvedValue([])
    useApp.getState().resetAll()
  })

  /*
   * 买东西以后只记在 owned_items、没写进角色衣柜（服务端那一下失败了）：
   * 启动时把 owned_items 并进衣柜，换装页才认得。只加，不扣钱，不穿上。
   */
  it('启动时把 owned_items 并进角色衣柜（只加不扣）', async () => {
    fetchBalance.mockResolvedValue(10)
    fetchMyEntries.mockResolvedValue({ refs: new Set(), firstAt: null })
    const p = useApp.getState().addPlayer('我', 'M')
    useApp.getState().setAvatarSex(p.id, 'm')
    fetchOwnedItems.mockResolvedValue([
      { item_id: 'jersey', player_id: p.id },
      { item_id: 'racket-blue', player_id: 'someone-else' },
      { item_id: 'desk', player_id: null },
    ])
    await startWallet('u1')
    const a = useApp.getState().avatars.find((x) => x.playerId === p.id)!
    expect(a.owned).toContain('jersey')
    expect(a.owned).not.toContain('racket-blue')
    expect(a.spent).toBe(0)
    expect(a.equipped.outfit).toBe('tee')
    expect(useApp.getState().avatars).toHaveLength(1)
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
    // 先问开没开张，再读余额：等它真走到读余额那一步再换号
    await vi.waitFor(() => expect(fetchBalance).toHaveBeenCalledTimes(1))
    stopWallet()
    fetchBalance.mockResolvedValueOnce(7)
    await startWallet('u2')
    expect(walletStore.getState().balance).toBe(7)
    release(999)
    await first
    expect(walletStore.getState()).toMatchObject({ uid: 'u2', balance: 7 })
  })

  /*
   * 认领时那一下 wallet-claim 失败了（离线、5xx、推不上去）：没有别的地方
   * 会再叫它。启动时把「我的球员里账上还没有 opening:<pid> 的」补叫一遍，
   * 在补结之前。服务端是一次性的，叫多了只是什么都不写。
   */
  it('启动时补叫 wallet-claim：只叫账上还没有开户余额的我的球员，在补结之前', async () => {
    fetchBalance.mockResolvedValue(10)
    const a = useApp.getState().addPlayer('我', 'M')
    const b = useApp.getState().addPlayer('另一个群的我', 'M')
    const other = useApp.getState().addPlayer('别人', 'M')
    useApp.setState({
      players: useApp.getState().players.map((p) =>
        p.id === other.id ? { ...p, ownerId: 'u2' } : { ...p, ownerId: 'u1' },
      ),
    })
    useApp.getState().addMatch({ ...match({ teamA: [a.id, 'p2'] }), id: undefined } as never)
    fetchMyEntries.mockResolvedValue({ refs: new Set([`opening:${b.id}`]), firstAt: 0 })
    const order: string[] = []
    claimOpening.mockReset()
    claimOpening.mockImplementation(async (pid: string) => void order.push(`claim:${pid}`))
    settle.mockReset()
    settle.mockImplementation(async () => void order.push('settle'))
    await startWallet('u1')
    expect(claimOpening).toHaveBeenCalledTimes(1)
    expect(claimOpening).toHaveBeenCalledWith(a.id)
    expect(order).toEqual([`claim:${a.id}`, 'settle'])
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

describe('商店：从钱包买', () => {
  beforeEach(() => {
    gate.open = 'open'
    stopWallet()
    buyFromWallet.mockReset()
    fetchBalance.mockReset()
    fetchBalance.mockResolvedValue(500)
    useApp.getState().resetAll()
  })

  const me = () => {
    const p = useApp.getState().addPlayer('我', 'M')
    useApp.getState().setAvatarSex(p.id, 'm')
    walletStore.setState({ uid: 'u1', balance: 500 })
    return p.id
  }
  const avatarOf = (id: string) => useApp.getState().avatars.find((x) => x.playerId === id)!

  it('买到：衣柜里有了、穿上了、本地不再扣 spent，余额重新读', async () => {
    const id = me()
    buyFromWallet.mockResolvedValue({ ok: true, balance: 410 })
    fetchBalance.mockResolvedValue(410)
    expect(await buyWithWallet(id, 'jersey')).toEqual({ ok: true, balance: 410 })
    expect(buyFromWallet).toHaveBeenCalledWith('jersey', id)
    const a = avatarOf(id)
    expect(a.owned).toContain('jersey')
    expect(a.equipped.outfit).toBe('jersey')
    expect(a.spent).toBe(0)
    expect(fetchBalance).toHaveBeenCalled()
    expect(walletStore.getState().balance).toBe(410)
  })

  it('钱不够 / 段位不够：什么都不改，把原因交回去', async () => {
    const id = me()
    const before = avatarOf(id)
    buyFromWallet.mockResolvedValue({ ok: false, reason: 'money' })
    expect(await buyWithWallet(id, 'jersey')).toEqual({ ok: false, reason: 'money' })
    buyFromWallet.mockResolvedValue({ ok: false, reason: 'level' })
    expect(await buyWithWallet(id, 'elite')).toEqual({ ok: false, reason: 'level' })
    expect(avatarOf(id)).toEqual(before)
  })

  /* 服务端说已经有了：说明 owned_items 里有，本地衣柜也该有 */
  it('服务端说已经有了：并进衣柜', async () => {
    const id = me()
    buyFromWallet.mockResolvedValue({ ok: false, reason: 'owned' })
    await buyWithWallet(id, 'jersey')
    expect(avatarOf(id).owned).toContain('jersey')
    expect(avatarOf(id).spent).toBe(0)
  })
})

/*
 * 绑了账号的球员绝不走本地买：本地买不碰钱包，钱包读不到的那一会儿
 * 就成了第二个花不完的钱包。
 */
describe('商店：走哪条路买', () => {
  beforeEach(() => {
    gate.open = 'open'
    stopWallet()
  })

  it('自己的号、钱包读到了：走钱包', () => {
    walletStore.setState({ uid: 'u1', balance: 100 })
    expect(buyRoute('u1')).toBe('wallet')
  })

  it('自己的号、钱包还没读到（离线 / 刚启动）：不买，也不走本地', () => {
    walletStore.setState({ uid: 'u1', balance: null })
    expect(buyRoute('u1')).toBe('offline')
  })

  it('没登录时绑了账号的球员：也不走本地', () => {
    expect(buyRoute('u1')).toBe('offline')
  })

  it('别人账号的球员：不能替他买', () => {
    walletStore.setState({ uid: 'u1', balance: 100 })
    expect(buyRoute('u2')).toBe('not-mine')
  })

  it('没绑账号的球员：照旧本地买', () => {
    expect(buyRoute(null)).toBe('local')
    expect(buyRoute(undefined)).toBe('local')
    walletStore.setState({ uid: 'u1', balance: 100 })
    expect(buyRoute(null)).toBe('local')
  })
})

/* ------------------------------------------------------------------ *
 * 钱包开张之前（服务端 wallet_is_open 说 false，或者还问不到）
 *
 * App 可能比服务端先上线。那时照钱包那一套走的话，人人看到 0 金币、
 * 买不了东西，每一场还白叫一次结算 —— 所以照旧：本地金币、本地买，
 * 不读余额、不认领、不补结。
 * ------------------------------------------------------------------ */
describe('钱包还没开张', () => {
  beforeEach(() => {
    gate.open = 'closed'
    stopWallet()
    settle.mockReset()
    claimOpening.mockReset()
    fetchBalance.mockReset()
    fetchMyEntries.mockReset()
    fetchOwnedItems.mockReset()
    useApp.getState().resetAll()
  })

  it('启动：不读余额、不认领、不补结，余额留着 null（界面照旧显示本地金币）', async () => {
    const p = useApp.getState().addPlayer('我', 'M')
    useApp.getState().claimPlayer(p.id, 'u1')
    useApp.getState().addMatch({ ...match({ teamA: [p.id, 'p2'] }), id: undefined } as never)
    claimOpening.mockClear()
    settle.mockClear()
    await startWallet('u1')
    expect(fetchWalletOpen).toHaveBeenCalled()
    expect(fetchBalance).not.toHaveBeenCalled()
    expect(fetchMyEntries).not.toHaveBeenCalled()
    expect(fetchOwnedItems).not.toHaveBeenCalled()
    expect(claimOpening).not.toHaveBeenCalled()
    expect(settle).not.toHaveBeenCalled()
    expect(walletStore.getState()).toMatchObject({ uid: 'u1', balance: null })
  })

  it('还问不到（断网、本机也没见过开张）：一样什么都不做', async () => {
    gate.open = 'unknown'
    await startWallet('u1')
    expect(fetchBalance).not.toHaveBeenCalled()
    expect(walletStore.getState().balance).toBeNull()
  })

  it('买东西：绑了账号的球员（自己的、别人的、没登录时）都照旧走本地', () => {
    expect(buyRoute('u1')).toBe('local')
    walletStore.setState({ uid: 'u1', balance: null })
    expect(buyRoute('u1')).toBe('local')
    expect(buyRoute('u2')).toBe('local')
    expect(buyRoute(null)).toBe('local')
  })

  it('还不知道开没开张：绑了账号的球员不买（不能先当成没开张）', () => {
    gate.open = 'unknown'
    expect(buyRoute('u1')).toBe('offline')
    walletStore.setState({ uid: 'u1', balance: 100 })
    expect(buyRoute('u1')).toBe('offline')
    expect(buyRoute(null)).toBe('local')
  })
})
