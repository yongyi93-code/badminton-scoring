import { chronological, decidedMatches, matchWinnerBySets, sideOf } from './ranking'
import type { Match } from '@/types'

/* ------------------------------------------------------------------ *
 * 每周挑战
 *
 * 每周三个：第一个固定是「打 3 场」，另外两个从一个小池子里轮换 ——
 * 同一周所有人拿到的是同一组，球友之间才聊得起来（「这周那个加分战
 * 你拿了没」）。按周号算，不随机，不落库。
 *
 * 一周从周一 00:00（手机本地时间）开始。
 *
 * 完成一个送 CHALLENGE_COINS 金币，直接算进金币余额（lib/avatar.ts 的
 * progressOf）。只认「金币那一套也认」的比赛 —— 打得太快、作废、友谊赛
 * 都不算，所以挑战不会变成刷金币的新路。从 CHALLENGES_START 那一周起算，
 * 不给以前的周补发。
 * ------------------------------------------------------------------ */

export const CHALLENGE_COINS = 20

/** 从这一周开始有挑战（2026-11-30，周一） */
export const CHALLENGES_START = new Date(2026, 10, 30).getTime()

const DAY = 24 * 60 * 60 * 1000

/** t 所在那一周的周一 00:00 */
export function weekStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  const dow = (d.getDay() + 6) % 7 // 周一 = 0
  d.setDate(d.getDate() - dow)
  return d.getTime()
}

/** 第几周（从 CHALLENGES_START 那一周数起，0 开始） */
export const weekIndex = (start: number) =>
  Math.round((weekStart(start) - weekStart(CHALLENGES_START)) / (7 * DAY))

export type ChallengeId =
  | 'play-3'
  | 'win-2'
  | 'new-partner'
  | 'deuce-win'
  | 'points-100'
  | 'big-win'
  | 'streak-3'

type Ctx = {
  playerId: string
  /** 这一周里算数的比赛，按时间排 */
  week: Match[]
  /** 这一周之前的全部比赛（认「以前没搭档过」用） */
  before: Match[]
}

type Def = {
  id: ChallengeId
  title: [string, string]
  goal: number
  measure: (c: Ctx) => number
}

const won = (m: Match, p: string) => matchWinnerBySets(m) === sideOf(m, p)
const mine = (m: Match, p: string) => (sideOf(m, p) === 'A' ? m.teamA : m.teamB)

const PLAY: Def = {
  id: 'play-3',
  title: ['这周打 3 场', 'Play 3 matches'],
  goal: 3,
  measure: (c) => c.week.length,
}

/** 轮换池。顺序别乱改 —— 改了这一周的挑战就变了 */
const POOL: Def[] = [
  {
    id: 'win-2',
    title: ['这周赢 2 场', 'Win 2 matches'],
    goal: 2,
    measure: (c) => c.week.filter((m) => won(m, c.playerId)).length,
  },
  {
    id: 'new-partner',
    title: ['跟一个没搭档过的人一起赢一场', 'Win with a partner you’ve never had'],
    goal: 1,
    measure: (c) => {
      const seen = new Set<string>()
      for (const m of c.before) for (const x of mine(m, c.playerId)) seen.add(x)
      for (const m of c.week) {
        const mates = mine(m, c.playerId).filter((x) => x !== c.playerId)
        if (won(m, c.playerId) && mates.some((x) => !seen.has(x))) return 1
        for (const x of mates) seen.add(x)
      }
      return 0
    },
  },
  {
    id: 'deuce-win',
    title: ['赢一局加分战（两边都到 20 分）', 'Win a deuce game (both sides reach 20)'],
    goal: 1,
    measure: (c) =>
      c.week.some((m) =>
        m.games.some((g) => {
          const s = sideOf(m, c.playerId)
          const a = s === 'A' ? g.a : g.b
          const b = s === 'A' ? g.b : g.a
          return a > b && b >= 20
        }),
      )
        ? 1
        : 0,
  },
  {
    id: 'points-100',
    title: ['这周拿 100 分', 'Score 100 points'],
    goal: 100,
    measure: (c) =>
      c.week.reduce((sum, m) => {
        const s = sideOf(m, c.playerId)
        return sum + m.games.reduce((x, g) => x + (s === 'A' ? g.a : g.b), 0)
      }, 0),
  },
  {
    id: 'big-win',
    title: ['赢一局领先 10 分以上', 'Win a game by 10+'],
    goal: 1,
    measure: (c) =>
      c.week.some((m) =>
        m.games.some((g) => {
          const s = sideOf(m, c.playerId)
          return (s === 'A' ? g.a - g.b : g.b - g.a) >= 10
        }),
      )
        ? 1
        : 0,
  },
  {
    id: 'streak-3',
    title: ['这周连赢 3 场', 'Win 3 in a row'],
    goal: 3,
    measure: (c) => {
      let cur = 0
      let best = 0
      for (const m of c.week) {
        cur = won(m, c.playerId) ? cur + 1 : 0
        best = Math.max(best, cur)
      }
      return best
    },
  },
]

/** 这一周是哪三个挑战。同一周所有人一样 */
export function challengesForWeek(start: number): Def[] {
  const i = ((weekIndex(start) % POOL.length) + POOL.length) % POOL.length
  return [PLAY, POOL[i], POOL[(i + 3) % POOL.length]]
}

export type ChallengeStatus = {
  id: ChallengeId
  title: [string, string]
  goal: number
  now: number
  done: boolean
}

const at = (m: Match) => m.endedAt ?? m.startedAt ?? 0

/**
 * 某人某一周的三个挑战和进度。
 *
 * counts：这一场算不算数（金币那一套的口径，由 lib/avatar.ts 传进来，
 * 免得这里反过来 import avatar 成环）。不传就是全算。
 */
export function weekChallenges(
  playerId: string,
  matches: Match[],
  start: number,
  counts: (m: Match) => boolean = () => true,
): ChallengeStatus[] {
  const ws = weekStart(start)
  const we = ws + 7 * DAY
  const mineAll = chronological(decidedMatches(matches)).filter(
    (m) => sideOf(m, playerId) && counts(m),
  )
  const ctx: Ctx = {
    playerId,
    week: mineAll.filter((m) => at(m) >= ws && at(m) < we),
    before: mineAll.filter((m) => at(m) < ws),
  }
  return challengesForWeek(ws).map((d) => {
    const now = Math.min(d.measure(ctx), d.goal)
    return { id: d.id, title: d.title, goal: d.goal, now, done: now >= d.goal }
  })
}

/** 挑战一共送了多少金币（从 CHALLENGES_START 起每一周加起来） */
export function challengeCoins(
  playerId: string,
  matches: Match[],
  counts: (m: Match) => boolean = () => true,
): number {
  const weeks = new Set<number>()
  for (const m of decidedMatches(matches)) {
    if (!sideOf(m, playerId) || !counts(m)) continue
    const t = at(m)
    if (t >= weekStart(CHALLENGES_START)) weeks.add(weekStart(t))
  }
  let done = 0
  for (const w of weeks) {
    done += weekChallenges(playerId, matches, w, counts).filter((c) => c.done).length
  }
  return done * CHALLENGE_COINS
}
