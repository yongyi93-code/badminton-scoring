import { describe, expect, it } from 'vitest'
import {
  CHALLENGE_COINS,
  CHALLENGES_START,
  challengeCoins,
  challengesForWeek,
  weekChallenges,
  weekStart,
} from '@/lib/challenges'
import type { Game, Match } from '@/types'

let seq = 0
const g = (a: number, b: number) => ({ a, b, points: null, serveInit: null }) as Game
/* 2026-12-07 是周一（挑战开始后第二周） */
const day = (d: number, h = 20) => new Date(2026, 11, d, h).getTime()
const match = (teamA: string[], teamB: string[], games: Game[], t: number) =>
  ({ id: `m${++seq}`, sessionId: 's', courtIndex: null, type: 'doubles', teamA, teamB, games, status: 'done', seq, endedAt: t }) as Match

describe('周', () => {
  it('周一 00:00 开始', () => {
    expect(new Date(weekStart(day(9))).getDate()).toBe(7) // 周三 → 周一 7 号
    expect(new Date(weekStart(day(13, 23))).getDate()).toBe(7) // 周日 → 同一周
    expect(new Date(weekStart(day(14, 0))).getDate()).toBe(14)
  })

  it('每周三个挑战，第一个固定打 3 场，后两个按周轮换', () => {
    const w1 = challengesForWeek(CHALLENGES_START).map((c) => c.id)
    const w2 = challengesForWeek(day(8)).map((c) => c.id)
    expect(w1[0]).toBe('play-3')
    expect(w2[0]).toBe('play-3')
    expect(new Set(w1).size).toBe(3)
    expect(w1.slice(1)).not.toEqual(w2.slice(1))
  })
})

describe('进度和金币', () => {
  const ms = [
    match(['me', 'p'], ['x', 'y'], [g(21, 10)], day(8)),
    match(['me', 'p'], ['x', 'y'], [g(21, 19)], day(9)),
    match(['me', 'p'], ['x', 'y'], [g(15, 21)], day(10)),
  ]

  it('打 3 场完成；上一周的不算进这一周', () => {
    const old = match(['me'], ['x'], [g(21, 5)], day(1))
    const st = weekChallenges('me', [old, ...ms], day(8))
    expect(st[0]).toMatchObject({ id: 'play-3', now: 3, done: true })
  })

  it('完成几个送几份金币；不算数的比赛（作弊式速打）不计', () => {
    const done = weekChallenges('me', ms, day(8)).filter((c) => c.done).length
    expect(challengeCoins('me', ms)).toBe(done * CHALLENGE_COINS)
    expect(challengeCoins('me', ms, () => false)).toBe(0)
  })

  it('开始那天之前的周不补发', () => {
    const before = [1, 2, 3].map((i) => match(['me'], ['x'], [g(21, 5)], new Date(2026, 10, 20 + i).getTime()))
    expect(challengeCoins('me', before)).toBe(0)
  })
})
