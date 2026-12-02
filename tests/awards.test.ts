import { describe, expect, it } from 'vitest'
import { clubMonths, monthlyAwards, type AwardId } from '@/lib/awards'
import type { Game, Match, Prediction, TeamSide } from '@/types'

let seq = 0
const NOV = { year: 2026, month: 10 }
const g = (a: number, b: number, points: TeamSide[] | null = null) => ({ a, b, points, serveInit: null }) as Game
const match = (teamA: string[], teamB: string[], game: Game, day = 5, month = 10, patch: Partial<Match> = {}) =>
  ({
    id: `m${++seq}`,
    sessionId: 's',
    courtIndex: null,
    type: 'doubles',
    teamA,
    teamB,
    games: [game],
    status: 'done',
    seq,
    endedAt: new Date(2026, month, day, 20, 0, seq).getTime(),
    ...patch,
  }) as Match

const find = (list: ReturnType<typeof monthlyAwards>, id: AwardId) => list.find((a) => a.id === id)

describe('月度颁奖', () => {
  const comeback: TeamSide[] = [...Array(6).fill('B'), ...Array(21).fill('A')]
  const ms = [
    // 阿明和小李一起赢 3 场，阿明还有一场翻盘
    match(['ming', 'li'], ['x', 'y'], g(21, 15)),
    match(['ming', 'li'], ['x', 'z'], g(21, 6, comeback)),
    match(['ming', 'li'], ['y', 'z'], g(21, 18)),
    // 阿明多打两场
    match(['ming', 'x'], ['y', 'z'], g(15, 21)),
    match(['ming', 'y'], ['x', 'z'], g(21, 19)),
    // 上个月的，不算
    match(['z', 'x'], ['y', 'li'], g(21, 5), 5, 9),
  ]

  it('铁人奖：本月打最多场', () => {
    const a = find(monthlyAwards(NOV, ms), 'ironman')!
    expect(a.winners).toEqual([['ming']])
    expect(a.value[0]).toBe('打了 5 场')
  })

  it('最佳组合：一起赢最多的两个人', () => {
    expect(find(monthlyAwards(NOV, ms), 'duo')?.winners).toEqual([['li', 'ming']])
  })

  it('逆转王：落后 5 分以上翻盘', () => {
    const a = find(monthlyAwards(NOV, ms), 'comeback')!
    expect(a.winners.flat().sort()).toEqual(['li', 'ming'])
  })

  it('胜率王要打满 5 场', () => {
    const a = find(monthlyAwards(NOV, ms), 'sharpshooter')!
    expect(a.winners).toEqual([['ming']])
    expect(a.value[0]).toBe('胜率 80%（4/5）')
  })

  it('预言家：竞猜赚最多', () => {
    const m = ms[0]
    const ps: Prediction[] = [
      { id: 'a', matchId: m.id, by: 'q', pick: 'A', stake: 20, at: 0 },
      { id: 'b', matchId: m.id, by: 'r', pick: 'B', stake: 20, at: 0 },
    ]
    expect(find(monthlyAwards(NOV, ms, ps), 'oracle')?.winners).toEqual([['q']])
    expect(find(monthlyAwards(NOV, ms), 'oracle')).toBeUndefined()
  })

  it('作废的不算；没打球的月份没有奖', () => {
    expect(monthlyAwards({ year: 2026, month: 0 }, ms)).toEqual([])
    const voided = ms.map((m) => ({ ...m, voidedAt: 1 }))
    expect(monthlyAwards(NOV, voided)).toEqual([])
  })

  it('群里打过球的月份，新的在前', () => {
    expect(clubMonths(ms)).toEqual([NOV, { year: 2026, month: 9 }])
  })
})
