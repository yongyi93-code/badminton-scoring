import { computeStats, rankPlayers } from './ranking'
import { RANK_MIN_GAMES, type Match, type PlayerStats } from '@/types'

/* ------------------------------------------------------------------ *
 * 赛季
 *
 * 一个季度一个赛季（1–3 月是 S1，以此类推），名字写成「2026 S4」。
 * 排名只看这个赛季里的比赛，所以每季大家从零起跑 —— 老玩家攒了
 * 几年的总榜，新人永远追不上；赛季榜每三个月给所有人一次机会。
 *
 * **MMR 和段位不动。** 那是「你整体有多强」，赛季是「这三个月谁打得最好」，
 * 两件事。清 MMR 会让人觉得被没收了东西。
 *
 * 赛季结束，前三名拿永久称号（🥇🥈🥉 2026 S3），挂在个人页上。
 * 和别的统计一样现算不落库：改了一场旧比分，那一季的名次也跟着对。
 *
 * 切比赛按球局日期（和排行榜「本季」那一档同一个口径，见 matchesInPeriod）。
 * ------------------------------------------------------------------ */

export type Season = { year: number; q: 1 | 2 | 3 | 4 }

/** 赛季榜至少打几场才算名次。和排行榜同一个门槛，免得榜上第三名拿不到称号 */
export const SEASON_MIN_GAMES = RANK_MIN_GAMES

export const seasonOf = (d: Date): Season => ({
  year: d.getFullYear(),
  q: (Math.floor(d.getMonth() / 3) + 1) as Season['q'],
})

export const seasonName = (s: Season) => `${s.year} S${s.q}`

const pad = (n: number) => String(n).padStart(2, '0')

/** 赛季的起止日期（含头不含尾），yyyy-mm-dd */
export function seasonRange(s: Season): { from: string; to: string } {
  const startMonth = (s.q - 1) * 3 + 1
  const end = s.q === 4 ? { y: s.year + 1, m: 1 } : { y: s.year, m: startMonth + 3 }
  return { from: `${s.year}-${pad(startMonth)}-01`, to: `${end.y}-${pad(end.m)}-01` }
}

export const prevSeason = (s: Season): Season =>
  s.q === 1 ? { year: s.year - 1, q: 4 } : { year: s.year, q: (s.q - 1) as Season['q'] }

/** 这个赛季还剩几天（含今天） */
export function daysLeft(s: Season, now = new Date()): number {
  const [y, m, d] = seasonRange(s).to.split('-').map(Number)
  const end = new Date(y, m - 1, d).getTime()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.max(0, Math.round((end - today) / 86400000))
}

export function matchesInSeason(
  sessions: { id: string; date: string }[],
  matches: Match[],
  s: Season,
): Match[] {
  const { from, to } = seasonRange(s)
  const ids = new Set(sessions.filter((x) => x.date >= from && x.date < to).map((x) => x.id))
  return matches.filter((m) => ids.has(m.sessionId))
}

/** 一个赛季的名次（只含达门槛的人） */
export function seasonStandings(
  sessions: { id: string; date: string }[],
  matches: Match[],
  playerIds: string[],
  s: Season,
): PlayerStats[] {
  const inSeason = matchesInSeason(sessions, matches, s)
  return rankPlayers(computeStats(inSeason, playerIds, SEASON_MIN_GAMES)).filter((x) => x.qualified)
}

export type SeasonTitle = { season: Season; place: 1 | 2 | 3 }

/**
 * 某人拿过的赛季称号（已经结束的赛季里的前三名），新的在前。
 *
 * 从有球局的最早那一季算到上一季。
 */
export function seasonTitles(
  playerId: string,
  sessions: { id: string; date: string }[],
  matches: Match[],
  playerIds: string[],
  now = new Date(),
): SeasonTitle[] {
  if (sessions.length === 0) return []
  const earliest = sessions.reduce((a, b) => (a.date < b.date ? a : b)).date
  const [ey, em] = earliest.split('-').map(Number)
  const first = seasonOf(new Date(ey, em - 1, 1))
  const out: SeasonTitle[] = []
  for (
    let s = prevSeason(seasonOf(now));
    s.year > first.year || (s.year === first.year && s.q >= first.q);
    s = prevSeason(s)
  ) {
    const top = seasonStandings(sessions, matches, playerIds, s).slice(0, 3)
    const i = top.findIndex((x) => x.playerId === playerId)
    if (i >= 0) out.push({ season: s, place: (i + 1) as SeasonTitle['place'] })
  }
  return out
}

export const MEDAL = ['🥇', '🥈', '🥉'] as const
