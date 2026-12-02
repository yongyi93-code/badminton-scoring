import { decidedMatches, matchWinnerBySets, sideOf } from './ranking'
import type { Match, Prediction, TeamSide } from '@/types'

/* ------------------------------------------------------------------ *
 * 赛前竞猜
 *
 * 场边的人押金币猜谁赢。规矩：
 *
 *   什么时候能押   比赛摆上场、还没打第一分。第一分之后押的一律不算
 *                 （at 晚于 firstPointAt），押了也是白押 —— 防看着比分押
 *   谁能押         不在这场里打的人。自己押自己输，就能故意输球赚钱
 *   押多少         STAKES 里挑一档，不能超过手上可用的金币
 *   怎么算         彩池制：输的那边押的金币，按押注比例分给猜对的人。
 *                 所有人押同一边、或者比赛作废/没分出胜负，就都原样退回
 *
 * 彩池制是为了**不凭空印钱**：金币只在押注的人之间换手，总数不变。
 * 固定赔率的话，大家都押热门，整个群的金币会越押越多。
 *
 * 结算现算不落库（和金币一样）：改了比分、作废一场，输赢自动重算。
 * ------------------------------------------------------------------ */

export const STAKES = [10, 20, 50] as const

/** 这一场现在还能不能押 */
export const predictionOpen = (m: Match) =>
  m.status !== 'done' && m.firstPointAt == null && m.games.every((g) => g.a === 0 && g.b === 0)

/** 这个人能不能押这一场（不能押自己打的） */
export const canPredict = (m: Match, playerId: string | null | undefined) =>
  !!playerId && predictionOpen(m) && !sideOf(m, playerId)

/** 这一注算不算数：押在第一分之前，而且押的人不在场上 */
export const valid = (p: Prediction, m: Match) =>
  !sideOf(m, p.by) && (m.firstPointAt == null || p.at <= m.firstPointAt)

export type Pool = { A: number; B: number; bettors: number }

export function poolOf(matchId: string, match: Match | undefined, predictions: Prediction[]): Pool {
  const pool: Pool = { A: 0, B: 0, bettors: 0 }
  for (const p of predictions) {
    if (p.matchId !== matchId || (match && !valid(p, match))) continue
    pool[p.pick] += p.stake
    pool.bettors++
  }
  return pool
}

/**
 * 一场比赛每个押注的人净赚多少（正赚负亏）。没结算就是空表。
 *
 * 赢的人分输家那边的池子：stake / 赢家总押注 × 输家总押注，向下取整。
 * 取整剩下的零头不发给任何人 —— 几个金币的零头，不值得为它定一条规矩。
 */
export function settle(match: Match, predictions: Prediction[]): Map<string, number> {
  const out = new Map<string, number>()
  const winner: TeamSide | null = matchWinnerBySets(match)
  if (!winner) return out
  const mine = predictions.filter((p) => p.matchId === match.id && valid(p, match))
  const loser: TeamSide = winner === 'A' ? 'B' : 'A'
  const winPool = mine.filter((p) => p.pick === winner).reduce((s, p) => s + p.stake, 0)
  const losePool = mine.filter((p) => p.pick === loser).reduce((s, p) => s + p.stake, 0)
  if (!winPool || !losePool) return out
  for (const p of mine) {
    out.set(
      p.by,
      p.pick === winner ? Math.floor((p.stake / winPool) * losePool) : -p.stake,
    )
  }
  return out
}

/** 一个人在所有已结算比赛上的竞猜净收益（算进金币余额） */
export function predictionNet(playerId: string, matches: Match[], predictions: Prediction[]): number {
  if (!predictions.length) return 0
  const byMatch = new Set(predictions.filter((p) => p.by === playerId).map((p) => p.matchId))
  if (!byMatch.size) return 0
  let net = 0
  for (const m of decidedMatches(matches)) {
    if (!byMatch.has(m.id)) continue
    net += settle(m, predictions).get(playerId) ?? 0
  }
  return net
}

/** 押着还没开奖的金币 —— 可用余额要先扣掉这些 */
export function lockedStake(playerId: string, matches: Match[], predictions: Prediction[]): number {
  const settled = new Set(decidedMatches(matches).map((m) => m.id))
  const byId = new Map(matches.map((m) => [m.id, m]))
  return predictions
    .filter((p) => {
      const m = byId.get(p.matchId)
      /* 比赛没了、作废、没分出胜负的，不锁 */
      return p.by === playerId && m && m.status !== 'done' && !settled.has(p.matchId) && valid(p, m)
    })
    .reduce((s, p) => s + p.stake, 0)
}
