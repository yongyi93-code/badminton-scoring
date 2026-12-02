import { describe, expect, it } from 'vitest'
import { activeMonths, defaultMonth, prevMonth, recapOf } from '@/lib/recap'
import type { Game, Match, Session, TeamSide } from '@/types'

let seq = 0
const NOV = { year: 2026, month: 10 }
const game = (a: number, b: number, points: TeamSide[] | null = null) => ({ a, b, points, serveInit: null }) as Game
const match = (teamA: string[], teamB: string[], g: Game, day: number, month = 10, sessionId = 's1') =>
  ({
    id: `m${++seq}`,
    sessionId,
    courtIndex: null,
    type: 'doubles',
    teamA,
    teamB,
    games: [g],
    status: 'done',
    seq,
    endedAt: new Date(2026, month, day, 20).getTime(),
  }) as Match

describe('月度回顾', () => {
  const comeback: TeamSide[] = [...Array(10).fill('B'), ...Array(21).fill('A')]
  const ms = [
    match(['me', 'p1'], ['x', 'y'], game(21, 15), 2),
    match(['me', 'p1'], ['x', 'z'], game(21, 10, comeback), 3, 10, 's2'),
    match(['me', 'p2'], ['x', 'y'], game(12, 21), 5),
    match(['me', 'p2'], ['x', 'q'], game(18, 21), 6),
    match(['me', 'p1'], ['x', 'y'], game(21, 5), 2, 9), // 10 月，不算
  ]
  const sessions = [{ id: 's1', venue: '城中馆' }, { id: 's2', venue: '北区馆' }] as Session[]
  const r = recapOf('me', NOV, ms, sessions)

  it('只算这个月的场次和分数', () => {
    expect(r.games).toBe(4)
    expect(r.wins).toBe(2)
    expect(r.pointsFor).toBe(21 + 21 + 12 + 18)
    expect(r.pointsAgainst).toBe(15 + 10 + 21 + 21)
  })

  it('最佳拍档、宿敌、常去球馆', () => {
    expect(r.partner).toEqual({ id: 'p1', wins: 2, games: 2 })
    expect(r.rival?.id).toBe('x')
    expect(r.rival?.losses).toBe(2)
    expect(r.venue).toEqual({ name: '城中馆', games: 3 })
  })

  it('最大翻盘和本月连胜', () => {
    expect(r.comeback?.gap).toBe(10)
    expect(r.comeback?.mine).toBe(21)
    expect(r.streak).toBe(2)
  })

  it('本月拿到的徽章（首胜在 10 月，不算本月）', () => {
    expect(r.badges.map((b) => b.id)).toContain('comeback')
    expect(r.badges.map((b) => b.id)).not.toContain('first-win')
  })

  it('一场没打的月：都是空的', () => {
    const empty = recapOf('me', { year: 2026, month: 0 }, ms, sessions)
    expect(empty.games).toBe(0)
    expect(empty.partner).toBeNull()
    expect(empty.rival).toBeNull()
  })

  it('打过球的月份，新的在前', () => {
    expect(activeMonths('me', ms)).toEqual([NOV, { year: 2026, month: 9 }])
  })

  it('月初头几天默认看上个月', () => {
    expect(defaultMonth(new Date(2026, 11, 3).getTime())).toEqual(NOV)
    expect(defaultMonth(new Date(2026, 11, 15).getTime())).toEqual({ year: 2026, month: 11 })
    expect(prevMonth({ year: 2026, month: 0 })).toEqual({ year: 2025, month: 11 })
  })
})
