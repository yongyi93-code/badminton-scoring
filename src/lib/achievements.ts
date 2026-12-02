import { chronological, decidedMatches, matchWinnerBySets, sideOf } from './ranking'
import { replayMatches } from './avatar'
import type { Match, Session, TeamSide } from '@/types'

/* ------------------------------------------------------------------ *
 * 成就徽章
 *
 * 和 MMR、金币一样，**全部从比赛记录重放出来，不落库**：
 * 作废一场，那一场带来的徽章自己就没了；改一个比分，徽章跟着变。
 * 落库的话就得另写一套「什么时候收回」，而那套迟早和战绩对不上。
 *
 * 算的口径和排行榜同一个（decidedMatches）：打完、分出胜负、没作废、
 * 不是友谊赛。友谊赛的客队只打这一晚，不该在常年的东西上留痕。
 *
 * 只发徽章，不发金币 —— 金币那套有一整套防刷的规矩（lib/avatar.ts），
 * 徽章另开一条赚钱的路，等于在那套规矩旁边挖一个洞。
 * ------------------------------------------------------------------ */

export type AchievementId =
  | 'first-win'
  | 'comeback'
  | 'dominant'
  | 'marathon'
  | 'streak-5'
  | 'streak-10'
  | 'giant-slayer'
  | 'social'
  | 'games-50'
  | 'games-100'
  | 'explorer'
  | 'night-owl'

export type Achievement = {
  id: AchievementId
  emoji: string
  /** [中文, English] */
  title: [string, string]
  how: [string, string]
  /** 第一次达成的那一场打完的时间。没达成是 undefined */
  at?: number
  /** 达成它的那一场 */
  matchId?: string
  /** 计数类的进度（交际王、百场……）；一次性的没有这一栏 */
  progress?: { now: number; goal: number }
}

type Def = Omit<Achievement, 'at' | 'matchId' | 'progress'> & { goal?: number }

export const DEFS: Def[] = [
  {
    id: 'first-win',
    emoji: '🎉',
    title: ['首胜', 'First win'],
    how: ['赢下第一场', 'Win your first match'],
  },
  {
    id: 'comeback',
    emoji: '🔄',
    title: ['大逆转', 'Comeback'],
    how: ['一局落后 8 分以上，最后赢下这一局（要逐分记分）', 'Win a game after trailing by 8+ (point-by-point scoring)'],
  },
  {
    id: 'dominant',
    emoji: '🧹',
    title: ['横扫', 'Whitewash'],
    how: ['赢一局，对手不到 5 分', 'Win a game with the other side under 5 points'],
  },
  {
    id: 'marathon',
    emoji: '🥵',
    title: ['拉锯战', 'Marathon'],
    how: ['赢下一局打到 25 分以上的加分战', 'Win a deuce game that goes past 25'],
  },
  {
    id: 'streak-5',
    emoji: '🔥',
    title: ['五连胜', '5 in a row'],
    how: ['连赢 5 场', 'Win 5 matches in a row'],
    goal: 5,
  },
  {
    id: 'streak-10',
    emoji: '☄️',
    title: ['十连胜', '10 in a row'],
    how: ['连赢 10 场', 'Win 10 matches in a row'],
    goal: 10,
  },
  {
    id: 'giant-slayer',
    emoji: '🗡️',
    title: ['以下克上', 'Giant slayer'],
    how: ['赢一场爆冷：开打前你们这队 MMR 比对面低', 'Win as the lower-MMR side'],
  },
  {
    id: 'social',
    emoji: '🤝',
    title: ['交际王', 'Social butterfly'],
    how: ['跟 15 个不同的人搭档打过双打', 'Partner 15 different people in doubles'],
    goal: 15,
  },
  {
    id: 'games-50',
    emoji: '🏸',
    title: ['半百', 'Fifty'],
    how: ['打满 50 场', 'Play 50 matches'],
    goal: 50,
  },
  {
    id: 'games-100',
    emoji: '💯',
    title: ['百场老将', 'Centurion'],
    how: ['打满 100 场', 'Play 100 matches'],
    goal: 100,
  },
  {
    id: 'explorer',
    emoji: '🗺️',
    title: ['跑馆达人', 'Explorer'],
    how: ['在 5 个不同的球馆打过', 'Play at 5 different venues'],
    goal: 5,
  },
  {
    id: 'night-owl',
    emoji: '🦉',
    title: ['夜猫子', 'Night owl'],
    how: ['半夜 11 点以后打完一场', 'Finish a match after 11 pm'],
  },
]

/** 「大逆转」要落后几分 */
export const COMEBACK_GAP = 8
/** 「横扫」：对手不到几分 */
export const DOMINANT_UNDER = 5
/** 「拉锯战」：赢的那边打到几分以上 */
export const MARATHON_AT = 25

/** 这一局里，side 那边最多落后过几分。没有逐分记录就是 0（算不出来，不猜） */
export function maxDeficit(points: TeamSide[] | null, side: TeamSide): number {
  if (!points) return 0
  let mine = 0
  let theirs = 0
  let worst = 0
  for (const p of points) {
    if (p === side) mine++
    else theirs++
    worst = Math.max(worst, theirs - mine)
  }
  return worst
}

const finishedAt = (m: Match) => m.endedAt ?? m.startedAt ?? 0

/**
 * 某个人的全部徽章：达成的带时间，没达成的带进度。
 *
 * sessions 用来认球馆（比赛只记了 sessionId）。不传就不算「跑馆达人」。
 */
export function achievementsOf(
  playerId: string,
  matches: Match[],
  sessions: Session[] = [],
): Achievement[] {
  const played = chronological(decidedMatches(matches)).filter((m) => sideOf(m, playerId))
  const venueOf = new Map(sessions.map((s) => [s.id, s.venue.trim().toLowerCase()]))
  const outcomes = replayMatches(matches).outcomes

  const got = new Map<AchievementId, { at: number; matchId: string }>()
  const earn = (id: AchievementId, m: Match) => {
    if (!got.has(id)) got.set(id, { at: finishedAt(m), matchId: m.id })
  }

  let streak = 0
  let bestStreak = 0
  const partners = new Set<string>()
  const venues = new Set<string>()

  played.forEach((m, i) => {
    const side = sideOf(m, playerId)!
    const won = matchWinnerBySets(m) === side

    if (won) {
      earn('first-win', m)
      streak++
      bestStreak = Math.max(bestStreak, streak)
      if (streak >= 5) earn('streak-5', m)
      if (streak >= 10) earn('streak-10', m)
      const o = outcomes.get(m.id)
      if (o?.upset && o.winner === side) earn('giant-slayer', m)
    } else {
      streak = 0
    }

    for (const g of m.games) {
      const mine = side === 'A' ? g.a : g.b
      const theirs = side === 'A' ? g.b : g.a
      if (mine <= theirs) continue
      if (maxDeficit(g.points, side) >= COMEBACK_GAP) earn('comeback', m)
      if (theirs < DOMINANT_UNDER) earn('dominant', m)
      if (mine > MARATHON_AT - 1 && theirs >= MARATHON_AT - 2) earn('marathon', m)
    }

    const team = side === 'A' ? m.teamA : m.teamB
    for (const mate of team) if (mate !== playerId) partners.add(mate)
    if (partners.size >= 15) earn('social', m)

    const v = venueOf.get(m.sessionId)
    if (v) venues.add(v)
    if (venues.size >= 5) earn('explorer', m)

    if (i + 1 >= 50) earn('games-50', m)
    if (i + 1 >= 100) earn('games-100', m)

    const t = finishedAt(m)
    if (t) {
      const h = new Date(t).getHours()
      if (h >= 23 || h < 4) earn('night-owl', m)
    }
  })

  const counts: Partial<Record<AchievementId, number>> = {
    'streak-5': bestStreak,
    'streak-10': bestStreak,
    social: partners.size,
    'games-50': played.length,
    'games-100': played.length,
    explorer: venues.size,
  }

  return DEFS.map(({ goal, ...d }) => {
    const hit = got.get(d.id)
    return {
      ...d,
      ...(hit ?? {}),
      ...(goal ? { progress: { now: Math.min(counts[d.id] ?? 0, goal), goal } } : {}),
    }
  })
}

/** 这一场让这个人新拿到哪些徽章。赛后那一屏用 */
export function unlockedBy(
  matchId: string,
  playerId: string,
  matches: Match[],
  sessions: Session[] = [],
): Achievement[] {
  return achievementsOf(playerId, matches, sessions).filter((a) => a.matchId === matchId)
}
