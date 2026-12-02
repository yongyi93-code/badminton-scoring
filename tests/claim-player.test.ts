import { beforeEach, describe, expect, it } from 'vitest'
import { useApp } from '@/store/useApp'
import { claimable, gamesOf, playedTogether, replaceId } from '@/lib/claimPlayer'
import type { Match, Player, Session } from '@/types'

/* ------------------------------------------------------------------ *
 * 认领别人帮你加的名字：之前打过的分要一笔不少地跟过来
 * ------------------------------------------------------------------ */

const player = (id: string, patch: Partial<Player> = {}): Player => ({
  id,
  name: id,
  level: 3,
  gender: 'M',
  archived: false,
  createdAt: 0,
  ...patch,
})

const match = (id: string, teamA: string[], teamB: string[], patch: Partial<Match> = {}) =>
  ({
    id,
    sessionId: 's1',
    courtIndex: null,
    type: 'doubles',
    teamA,
    teamB,
    games: [{ a: 21, b: 15, points: null, serveInit: { servingTeam: 'A', rightA: teamA[0], rightB: teamB[0] } }],
    status: 'done',
    seq: 1,
    scoreOk: [teamA[0]],
    ...patch,
  }) as unknown as Match

const session = (playerIds: string[], patch: Partial<Session> = {}) =>
  ({
    id: 's1',
    date: '2026-12-01',
    venue: 'X',
    courtCount: 1,
    playerIds,
    defaultType: 'doubles',
    status: 'ended',
    createdAt: 0,
    fee: { courtFee: 0, shuttleCount: 0, shuttleUnitPrice: 0, paidPlayerIds: playerIds },
    createdBy: playerIds[0],
    ...patch,
  }) as unknown as Session

describe('名单', () => {
  it('只列没人认领、没退群、不是客队、不是自己的名字', () => {
    const list = claimable(
      [
        player('guest-1'),
        player('owned', { ownerId: 'u1' }),
        player('gone', { archived: true }),
        player('guest:away'),
        player('merged', { mergedInto: 'x' }),
        player('me'),
      ],
      'me',
    )
    expect(list.map((p) => p.id)).toEqual(['guest-1'])
  })

  it('场数不算作废的', () => {
    const ms = [match('m1', ['g', 'a'], ['b', 'c']), match('m2', ['g', 'a'], ['b', 'c'], { voidedAt: 1 })]
    expect(gamesOf('g', ms)).toBe(1)
  })
})

describe('换 id', () => {
  it('哪一层都换到，没变的部分原样返回', () => {
    const data = { a: ['g', 'x'], b: { c: 'g', d: 'keep' }, e: [{ f: 'g' }], untouched: { z: 1 } }
    const out = replaceId(data, 'g', 'me')
    expect(out).toEqual({ a: ['me', 'x'], b: { c: 'me', d: 'keep' }, e: [{ f: 'me' }], untouched: { z: 1 } })
    expect(out.untouched).toBe(data.untouched)
    expect(replaceId(data, 'nope', 'me')).toBe(data)
  })

  it('换完去重：两个名字都在出席名单上，合完只剩一个', () => {
    expect(replaceId(['g', 'me', 'x'], 'g', 'me')).toEqual(['me', 'x'])
  })
})

describe('合并', () => {
  beforeEach(() => {
    useApp.getState().resetAll()
  })

  it('旧名字的比分、出席、付款、发球站位全并过来，旧名字收起来', () => {
    useApp.setState({
      players: [player('me', { ownerId: 'u1' }), player('g'), player('a'), player('b'), player('c')],
      sessions: [session(['g', 'a', 'b', 'c'])],
      matches: [match('m1', ['g', 'a'], ['b', 'c']), match('m2', ['me', 'a'], ['b', 'c'])],
    })
    expect(useApp.getState().mergePlayerInto('g', 'me')).toBe(true)
    const s = useApp.getState()
    const m1 = s.matches.find((m) => m.id === 'm1')!
    expect(m1.teamA).toEqual(['me', 'a'])
    expect(m1.games[0].serveInit?.rightA).toBe('me')
    expect(m1.scoreOk).toEqual(['me'])
    expect(s.sessions[0].playerIds).toEqual(['me', 'a', 'b', 'c'])
    expect(s.sessions[0].fee.paidPlayerIds).toContain('me')
    expect(s.sessions[0].createdBy).toBe('me')
    expect(gamesOf('me', s.matches)).toBe(2)
    expect(gamesOf('g', s.matches)).toBe(0)
    const g = s.players.find((p) => p.id === 'g')!
    expect(g.archived).toBe(true)
    expect(g.mergedInto).toBe('me')
  })

  it('两个名字同场打过 —— 不是同一个人，拒绝', () => {
    useApp.setState({
      players: [player('me', { ownerId: 'u1' }), player('g'), player('b'), player('c')],
      matches: [match('m1', ['g', 'me'], ['b', 'c'])],
    })
    expect(playedTogether('g', 'me', useApp.getState().matches)).toBe(1)
    expect(useApp.getState().mergePlayerInto('g', 'me')).toBe(false)
    expect(useApp.getState().matches[0].teamA).toEqual(['g', 'me'])
  })

  it('有主的名字并不过来', () => {
    useApp.setState({ players: [player('me', { ownerId: 'u1' }), player('g', { ownerId: 'u2' })] })
    expect(useApp.getState().mergePlayerInto('g', 'me')).toBe(false)
  })
})
