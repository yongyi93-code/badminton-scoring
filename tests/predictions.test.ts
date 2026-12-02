import { beforeEach, describe, expect, it } from 'vitest'
import { canPredict, lockedStake, poolOf, predictionNet, settle, valid } from '@/lib/predictions'
import { progressOf } from '@/lib/avatar'
import { useApp } from '@/store/useApp'
import type { Game, Match, Prediction, TeamSide } from '@/types'

const g = (a: number, b: number) => ({ a, b, points: null, serveInit: null }) as Game
const match = (patch: Partial<Match> = {}) =>
  ({
    id: 'm1',
    sessionId: 's',
    courtIndex: 0,
    type: 'doubles',
    teamA: ['a1', 'a2'],
    teamB: ['b1', 'b2'],
    games: [g(0, 0)],
    status: 'playing',
    seq: 1,
    ...patch,
  }) as Match
const bet = (by: string, pick: TeamSide, stake: number, at = 100): Prediction => ({
  id: `m1:${by}`,
  matchId: 'm1',
  by,
  pick,
  stake,
  at,
})
const done = (a: number, b: number) =>
  match({ status: 'done', games: [g(a, b)], firstPointAt: 200, endedAt: 1000 })

describe('能不能押', () => {
  it('场上的人不能押；开打后不能押', () => {
    expect(canPredict(match(), 'x')).toBe(true)
    expect(canPredict(match(), 'a1')).toBe(false)
    expect(canPredict(match({ firstPointAt: 5, games: [g(1, 0)] }), 'x')).toBe(false)
  })

  it('第一分之后押的不算', () => {
    expect(valid(bet('x', 'A', 10, 300), done(21, 10))).toBe(false)
    expect(valid(bet('x', 'A', 10, 100), done(21, 10))).toBe(true)
  })
})

describe('结算：彩池制，金币不凭空多出来', () => {
  it('猜对的人按押注比例分押错那边的池子', () => {
    const ps = [bet('x', 'A', 20), bet('y', 'A', 10), bet('z', 'B', 30)]
    const r = settle(done(21, 15), ps)
    expect(r.get('x')).toBe(20)
    expect(r.get('y')).toBe(10)
    expect(r.get('z')).toBe(-30)
    expect([...r.values()].reduce((s, n) => s + n, 0)).toBe(0)
  })

  it('大家都押同一边：全部退回', () => {
    expect(settle(done(21, 15), [bet('x', 'A', 20), bet('y', 'A', 10)]).size).toBe(0)
  })

  it('没分出胜负、作废：不结算', () => {
    expect(settle(done(0, 0), [bet('x', 'A', 20), bet('z', 'B', 20)]).size).toBe(0)
    const voided = { ...done(21, 15), voidedAt: 1 }
    expect(predictionNet('x', [voided], [bet('x', 'A', 20), bet('z', 'B', 20)])).toBe(0)
  })

  it('彩池和押着还没开奖的金币', () => {
    const ps = [bet('x', 'A', 20), bet('z', 'B', 30)]
    expect(poolOf('m1', match(), ps)).toEqual({ A: 20, B: 30, bettors: 2 })
    expect(lockedStake('x', [match()], ps)).toBe(20)
    expect(lockedStake('x', [done(21, 1)], ps)).toBe(0)
  })

  it('输赢算进金币余额，扣不到负数', () => {
    const ps = [bet('x', 'A', 20), bet('z', 'B', 30)]
    expect(progressOf('x', [done(21, 15)], ps).coins).toBe(30)
    expect(progressOf('z', [done(21, 15)], ps).coins).toBe(0)
  })
})

describe('存档', () => {
  beforeEach(() => useApp.getState().resetAll())

  it('一人一场一注，再押就是改押；可以撤回', () => {
    useApp.setState({ meId: 'x' })
    useApp.getState().predict('m1', 'A', 10)
    useApp.getState().predict('m1', 'B', 20)
    expect(useApp.getState().predictions).toEqual([
      expect.objectContaining({ id: 'm1:x', pick: 'B', stake: 20 }),
    ])
    useApp.getState().unpredict('m1')
    expect(useApp.getState().predictions).toEqual([])
  })
})
