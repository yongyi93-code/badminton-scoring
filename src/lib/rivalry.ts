import { chronological, decidedMatches, matchWinnerBySets, sideOf } from './ranking'
import { scoreLine } from './scoring'
import type { Match, TeamSide } from '@/types'

/* ------------------------------------------------------------------ *
 * 宿敌提醒
 *
 * 一场比赛摆上场、还没开打的时候，看一眼这几个人以前的交手记录，
 * 挑一两句最有戏的说出来：
 *
 *   复仇战   场上有人一直输给对面某个人（交手 ≥ 3 次，输的比赢的多 2 场以上）
 *   再交手   一模一样的两队以前打过，上次谁赢、几比几
 *
 * 只说，不改任何东西。口径同排行榜（decidedMatches）。
 * ------------------------------------------------------------------ */

export type MatchupNote =
  | {
      kind: 'revenge'
      /** 一直输的那个 */
      underdog: string
      /** 一直赢的那个 */
      nemesis: string
      games: number
      losses: number
    }
  | {
      kind: 'rematch'
      /** 上次赢的是这一场的哪一边 */
      winner: TeamSide
      score: string
      at: number
    }

const teamKey = (ids: string[]) => [...ids].sort().join('|')

/** 至少交手几次才算宿敌 */
export const REVENGE_MIN_GAMES = 3
/** 输的比赢的多几场 */
export const REVENGE_MARGIN = 2

export function matchupNotes(match: Match, matches: Match[]): MatchupNote[] {
  const past = chronological(decidedMatches(matches)).filter((m) => m.id !== match.id)
  const notes: MatchupNote[] = []

  /* 再交手：同样的两队（不管谁是 A 谁是 B） */
  const a = teamKey(match.teamA)
  const b = teamKey(match.teamB)
  for (let i = past.length - 1; i >= 0; i--) {
    const m = past[i]
    const ma = teamKey(m.teamA)
    const mb = teamKey(m.teamB)
    if (!((ma === a && mb === b) || (ma === b && mb === a))) continue
    const w = matchWinnerBySets(m)!
    /* 把上一场的赢家换算成这一场的哪一边 */
    const winnerIds = w === 'A' ? m.teamA : m.teamB
    const winner: TeamSide = teamKey(winnerIds) === a ? 'A' : 'B'
    /* 比分也从这一场 A 队的角度写 */
    const games = ma === a ? m.games : m.games.map((g) => ({ ...g, a: g.b, b: g.a }))
    notes.push({ kind: 'rematch', winner, score: scoreLine(games), at: m.endedAt ?? 0 })
    break
  }

  /* 复仇战：两边各挑一个人，看他们的交手记录 */
  let best: Extract<MatchupNote, { kind: 'revenge' }> | null = null
  for (const p of [...match.teamA, ...match.teamB]) {
    const foes = match.teamA.includes(p) ? match.teamB : match.teamA
    for (const q of foes) {
      let games = 0
      let losses = 0
      for (const m of past) {
        const sp = sideOf(m, p)
        const sq = sideOf(m, q)
        if (!sp || !sq || sp === sq) continue
        games++
        if (matchWinnerBySets(m) !== sp) losses++
      }
      const wins = games - losses
      if (games < REVENGE_MIN_GAMES || losses - wins < REVENGE_MARGIN) continue
      if (!best || losses - wins > best.losses - (best.games - best.losses)) {
        best = { kind: 'revenge', underdog: p, nemesis: q, games, losses }
      }
    }
  }
  if (best) notes.push(best)

  return notes
}
