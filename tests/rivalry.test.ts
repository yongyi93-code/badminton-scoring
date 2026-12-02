import { describe, expect, it } from 'vitest'
import { matchupNotes } from '@/lib/rivalry'
import type { Game, Match } from '@/types'

let seq = 0
const g = (a: number, b: number) => ({ a, b, points: null, serveInit: null }) as Game
const match = (teamA: string[], teamB: string[], games: Game[] = [], status = 'done') =>
  ({
    id: `m${++seq}`,
    sessionId: 's',
    courtIndex: null,
    type: 'doubles',
    teamA,
    teamB,
    games,
    status,
    seq,
    endedAt: seq * 1000,
  }) as Match

describe('宿敌提醒', () => {
  it('一直输给对面某人：复仇战', () => {
    const past = [
      match(['me', 'p'], ['x', 'y'], [g(15, 21)]),
      match(['me', 'q'], ['x', 'z'], [g(18, 21)]),
      match(['me', 'p'], ['x', 'z'], [g(19, 21)]),
    ]
    const now = match(['me', 'r'], ['x', 'w'], [], 'playing')
    const notes = matchupNotes(now, [...past, now])
    expect(notes).toContainEqual({ kind: 'revenge', underdog: 'me', nemesis: 'x', games: 3, losses: 3 })
  })

  it('输赢差不多就不算宿敌', () => {
    const past = [
      match(['me'], ['x'], [g(15, 21)]),
      match(['me'], ['x'], [g(21, 15)]),
      match(['me'], ['x'], [g(15, 21)]),
    ]
    const now = match(['me'], ['x'], [], 'playing')
    expect(matchupNotes(now, [...past, now]).some((n) => n.kind === 'revenge')).toBe(false)
  })

  it('同样两队再交手：报上次结果，换边也认得、比分按这一场的方向写', () => {
    const past = [match(['x', 'y'], ['me', 'p'], [g(21, 17)])]
    const now = match(['p', 'me'], ['y', 'x'], [], 'playing')
    const notes = matchupNotes(now, [...past, now])
    expect(notes[0]).toMatchObject({ kind: 'rematch', winner: 'B', score: '17-21' })
  })
})
