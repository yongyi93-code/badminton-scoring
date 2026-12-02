import { describe, expect, it } from 'vitest'
import { achievementsOf, maxDeficit, unlockedBy, type AchievementId } from '@/lib/achievements'
import type { Game, Match, Session, TeamSide } from '@/types'

/* 一场比赛：teamA 赢或输，比分自己给，时间按 seq 往后排 */
let seq = 0
const game = (a: number, b: number, points: TeamSide[] | null = null): Game =>
  ({ a, b, points, serveInit: null }) as Game
const match = (teamA: string[], teamB: string[], games: Game[], patch: Partial<Match> = {}) => {
  seq++
  return {
    id: `m${seq}`,
    sessionId: 's1',
    courtIndex: null,
    type: teamA.length > 1 ? 'doubles' : 'singles',
    teamA,
    teamB,
    games,
    status: 'done',
    seq,
    // 白天打完，免得误触「夜猫子」
    endedAt: new Date(2026, 10, 1, 20, 0, seq).getTime(),
    ...patch,
  } as Match
}
const win = (me = 'me', mate = 'p', foes = ['x', 'y']) => match([me, mate], foes, [game(21, 15)])
const lose = () => match(['me', 'p'], ['x', 'y'], [game(15, 21)])
const has = (list: ReturnType<typeof achievementsOf>, id: AchievementId) =>
  list.find((a) => a.id === id)?.at !== undefined

describe('落后几分', () => {
  it('逐分算出最大落后', () => {
    const pts: TeamSide[] = [...Array(10).fill('B'), ...Array(21).fill('A')]
    expect(maxDeficit(pts, 'A')).toBe(10)
    expect(maxDeficit(null, 'A')).toBe(0)
  })
})

describe('徽章', () => {
  it('首胜：输的不算，赢第一场才有', () => {
    expect(has(achievementsOf('me', [lose()]), 'first-win')).toBe(false)
    expect(has(achievementsOf('me', [lose(), win()]), 'first-win')).toBe(true)
  })

  it('大逆转：落后 8 分翻盘才算；没有逐分记录的不猜', () => {
    const pts: TeamSide[] = [...Array(9).fill('B'), ...Array(21).fill('A')]
    expect(has(achievementsOf('me', [match(['me'], ['x'], [game(21, 9, pts)])]), 'comeback')).toBe(true)
    expect(has(achievementsOf('me', [match(['me'], ['x'], [game(21, 9)])]), 'comeback')).toBe(false)
  })

  it('横扫、拉锯战', () => {
    const list = achievementsOf('me', [
      match(['me'], ['x'], [game(21, 4)]),
      match(['me'], ['x'], [game(26, 24)]),
    ])
    expect(has(list, 'dominant')).toBe(true)
    expect(has(list, 'marathon')).toBe(true)
    expect(has(achievementsOf('me', [match(['me'], ['x'], [game(21, 19)])]), 'marathon')).toBe(false)
  })

  it('五连胜：中间输一场就重新数，进度显示历史最好', () => {
    const ms = [win(), win(), win(), win(), lose(), win(), win()]
    const list = achievementsOf('me', ms)
    expect(has(list, 'streak-5')).toBe(false)
    expect(list.find((a) => a.id === 'streak-5')?.progress).toEqual({ now: 4, goal: 5 })
    expect(has(achievementsOf('me', [...ms, win(), win(), win()]), 'streak-5')).toBe(true)
  })

  it('作废的比赛不给徽章', () => {
    const m = match(['me'], ['x'], [game(21, 3)], { voidedAt: 1 })
    expect(has(achievementsOf('me', [m]), 'dominant')).toBe(false)
  })

  it('交际王数不同的搭档', () => {
    const ms = Array.from({ length: 15 }, (_, i) => win('me', `mate${i}`))
    expect(has(achievementsOf('me', ms), 'social')).toBe(true)
    expect(has(achievementsOf('me', ms.slice(0, 14)), 'social')).toBe(false)
  })

  it('跑馆达人按球局的球馆认，大小写空格不算两个馆', () => {
    const sessions = ['A馆', 'B馆', 'C馆', 'D馆', 'E馆 ', 'a馆'].map(
      (venue, i) => ({ id: `s${i}`, venue }) as Session,
    )
    const ms = sessions.slice(0, 5).map((s) => match(['me'], ['x'], [game(21, 10)], { sessionId: s.id }))
    expect(has(achievementsOf('me', ms, sessions), 'explorer')).toBe(true)
    const dup = [0, 5, 1, 2].map((i) => match(['me'], ['x'], [game(21, 10)], { sessionId: `s${i}` }))
    expect(achievementsOf('me', dup, sessions).find((a) => a.id === 'explorer')?.progress?.now).toBe(3)
  })

  it('夜猫子：11 点以后打完', () => {
    const late = match(['me'], ['x'], [game(15, 21)], { endedAt: new Date(2026, 10, 1, 23, 30).getTime() })
    expect(has(achievementsOf('me', [late]), 'night-owl')).toBe(true)
  })

  it('哪一场解锁了什么', () => {
    const a = win()
    const b = match(['me'], ['x'], [game(21, 2)])
    expect(unlockedBy(a.id, 'me', [a, b]).map((x) => x.id)).toEqual(['first-win'])
    expect(unlockedBy(b.id, 'me', [a, b]).map((x) => x.id)).toEqual(['dominant'])
  })
})
