import { chronological, decidedMatches, matchWinnerBySets, sideOf } from './ranking'
import { replayMatches } from './avatar'
import { achievementsOf, maxDeficit, type Achievement } from './achievements'
import type { Match, Session } from '@/types'

/* ------------------------------------------------------------------ *
 * 月度回顾
 *
 * 一个人一个月打得怎么样，做成一张能发到群里的卡。
 * 和别的统计一样从比赛记录现算，不落库。口径同排行榜（decidedMatches）。
 *
 * 按**打完的时间**归月（endedAt），不按球局日期：一场跨过午夜的局，
 * 后半夜那几场就算下个月 —— 这点小偏差不值得为它去翻球局。
 * ------------------------------------------------------------------ */

export type MonthKey = { year: number; month: number } // month 0–11

export type Recap = {
  month: MonthKey
  games: number
  wins: number
  losses: number
  winRate: number
  pointsFor: number
  pointsAgainst: number
  /** 这个月 MMR 净变化 */
  mmrDelta: number
  /** 这个月一起赢得最多的搭档 */
  partner: { id: string; wins: number; games: number } | null
  /** 这个月输给他最多的对手 */
  rival: { id: string; losses: number; games: number } | null
  /** 这个月去得最多的球馆 */
  venue: { name: string; games: number } | null
  /** 这个月最大的一次翻盘：落后几分、那一局的比分 */
  comeback: { gap: number; mine: number; theirs: number; matchId: string } | null
  /** 这个月里最长的连胜 */
  streak: number
  /** 这个月拿到的徽章 */
  badges: Achievement[]
}

const at = (m: Match) => m.endedAt ?? m.startedAt ?? 0

export const inMonth = (t: number, { year, month }: MonthKey) => {
  const d = new Date(t)
  return d.getFullYear() === year && d.getMonth() === month
}

export const monthOf = (t: number): MonthKey => {
  const d = new Date(t)
  return { year: d.getFullYear(), month: d.getMonth() }
}

export const prevMonth = ({ year, month }: MonthKey): MonthKey =>
  month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 }

export const nextMonth = ({ year, month }: MonthKey): MonthKey =>
  month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 }

/**
 * 默认看哪个月。
 *
 * 月初头几天这个月还没打几场，回顾卡几乎是空的 —— 那时候人想看的
 * 其实是**上个月**。所以 7 号之前默认上个月，之后看本月。
 */
export function defaultMonth(now = Date.now()): MonthKey {
  const d = new Date(now)
  const cur = monthOf(now)
  return d.getDate() < 7 ? prevMonth(cur) : cur
}

/** 这个人打过球的那些月份，新的在前。月份切换只在这些月之间跳 */
export function activeMonths(playerId: string, matches: Match[]): MonthKey[] {
  const keys = new Map<string, MonthKey>()
  for (const m of decidedMatches(matches)) {
    if (!sideOf(m, playerId)) continue
    const k = monthOf(at(m))
    keys.set(`${k.year}-${k.month}`, k)
  }
  return [...keys.values()].sort((a, b) => b.year - a.year || b.month - a.month)
}

function top<T>(tally: Map<string, T>, score: (t: T) => number): [string, T] | null {
  let best: [string, T] | null = null
  for (const e of tally) {
    if (score(e[1]) <= 0) continue
    if (!best || score(e[1]) > score(best[1])) best = e
  }
  return best
}

export function recapOf(
  playerId: string,
  month: MonthKey,
  matches: Match[],
  sessions: Session[] = [],
): Recap {
  const played = chronological(decidedMatches(matches)).filter(
    (m) => sideOf(m, playerId) && inMonth(at(m), month),
  )
  const outcomes = replayMatches(matches).outcomes
  const venueOf = new Map(sessions.map((s) => [s.id, s.venue.trim()]))

  let wins = 0
  let pointsFor = 0
  let pointsAgainst = 0
  let mmrDelta = 0
  let streak = 0
  let bestStreak = 0
  const partners = new Map<string, { wins: number; games: number }>()
  const rivals = new Map<string, { losses: number; games: number }>()
  const venues = new Map<string, { name: string; games: number }>()
  let comeback: Recap['comeback'] = null

  for (const m of played) {
    const side = sideOf(m, playerId)!
    const won = matchWinnerBySets(m) === side
    if (won) {
      wins++
      streak++
      bestStreak = Math.max(bestStreak, streak)
    } else streak = 0

    for (const g of m.games) {
      const mine = side === 'A' ? g.a : g.b
      const theirs = side === 'A' ? g.b : g.a
      pointsFor += mine
      pointsAgainst += theirs
      if (mine > theirs) {
        const gap = maxDeficit(g.points, side)
        if (gap > 0 && (!comeback || gap > comeback.gap)) {
          comeback = { gap, mine, theirs, matchId: m.id }
        }
      }
    }

    mmrDelta += outcomes.get(m.id)?.impacts.find((i) => i.playerId === playerId)?.delta ?? 0

    const mates = (side === 'A' ? m.teamA : m.teamB).filter((x) => x !== playerId)
    for (const p of mates) {
      const c = partners.get(p) ?? { wins: 0, games: 0 }
      partners.set(p, { wins: c.wins + (won ? 1 : 0), games: c.games + 1 })
    }
    for (const p of side === 'A' ? m.teamB : m.teamA) {
      const c = rivals.get(p) ?? { losses: 0, games: 0 }
      rivals.set(p, { losses: c.losses + (won ? 0 : 1), games: c.games + 1 })
    }

    const v = venueOf.get(m.sessionId)
    if (v) {
      const key = v.toLowerCase()
      const c = venues.get(key) ?? { name: v, games: 0 }
      venues.set(key, { name: c.name, games: c.games + 1 })
    }
  }

  const partner = top(partners, (p) => p.wins * 1000 + p.games)
  const rival = top(rivals, (r) => r.losses * 1000 - r.games)
  const venue = top(venues, (v) => v.games)

  return {
    month,
    games: played.length,
    wins,
    losses: played.length - wins,
    winRate: played.length ? wins / played.length : 0,
    pointsFor,
    pointsAgainst,
    mmrDelta,
    partner: partner && partner[1].wins > 0 ? { id: partner[0], ...partner[1] } : null,
    rival: rival && rival[1].losses > 0 ? { id: rival[0], ...rival[1] } : null,
    venue: venue ? venue[1] : null,
    comeback,
    streak: bestStreak,
    badges: achievementsOf(playerId, matches, sessions).filter((a) => a.at && inMonth(a.at, month)),
  }
}
