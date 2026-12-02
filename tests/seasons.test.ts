import { describe, expect, it } from 'vitest'
import {
  daysLeft,
  matchesInSeason,
  seasonName,
  seasonOf,
  seasonRange,
  seasonStandings,
  seasonTitles,
} from '@/lib/seasons'
import type { Game, Match } from '@/types'

let seq = 0
const g = (a: number, b: number) => ({ a, b, points: null, serveInit: null }) as Game
const match = (sessionId: string, winner: string, loser: string) =>
  ({ id: `m${++seq}`, sessionId, courtIndex: null, type: 'singles', teamA: [winner], teamB: [loser], games: [g(21, 10)], status: 'done', seq, endedAt: seq }) as Match

describe('赛季', () => {
  it('季度切法和名字', () => {
    expect(seasonName(seasonOf(new Date(2026, 11, 2)))).toBe('2026 S4')
    expect(seasonRange({ year: 2026, q: 4 })).toEqual({ from: '2026-10-01', to: '2027-01-01' })
    expect(seasonRange({ year: 2026, q: 1 })).toEqual({ from: '2026-01-01', to: '2026-04-01' })
    expect(daysLeft({ year: 2026, q: 4 }, new Date(2026, 11, 30))).toBe(2)
  })

  const sessions = [
    { id: 'q3', date: '2026-08-10' },
    { id: 'q4', date: '2026-11-10' },
  ]
  /* 上一季（S3）：a 5 胜，b 胜 3 输 2，c 输 6；d 只打 1 场不够门槛 */
  const ms = [
    ...Array.from({ length: 5 }, () => match('q3', 'a', 'c')),
    ...Array.from({ length: 3 }, () => match('q3', 'b', 'c')),
    ...Array.from({ length: 2 }, () => match('q3', 'a', 'b')),
    match('q3', 'd', 'c'),
    match('q4', 'c', 'a'),
  ]
  const ids = ['a', 'b', 'c', 'd']

  it('只算这一季的比赛，门槛 5 场', () => {
    expect(matchesInSeason(sessions, ms, { year: 2026, q: 4 })).toHaveLength(1)
    const st = seasonStandings(sessions, ms, ids, { year: 2026, q: 3 })
    expect(st.map((x) => x.playerId)).toEqual(['a', 'b', 'c'])
  })

  it('结束了的赛季，前三名拿称号；本赛季还没结束不发', () => {
    const now = new Date(2026, 11, 2)
    expect(seasonTitles('a', sessions, ms, ids, now)).toEqual([{ season: { year: 2026, q: 3 }, place: 1 }])
    expect(seasonTitles('c', sessions, ms, ids, now)[0].place).toBe(3)
    expect(seasonTitles('d', sessions, ms, ids, now)).toEqual([])
  })
})
