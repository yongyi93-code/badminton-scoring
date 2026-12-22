import { chronological, decidedMatches, matchWinnerBySets } from './ranking'
import { replayMatches } from './avatar'
import { maxDeficit } from './achievements'
import { inMonth, monthOf, type MonthKey } from './recap'
import { settle } from './predictions'
import { RANK_MIN_GAMES, type Match, type Prediction } from '@/types'

/* ------------------------------------------------------------------ *
 * 月度颁奖典礼
 *
 * 月度回顾是给一个人看的；这个是给**整个群**看的：每月一张颁奖名单，
 * 发到群里。奖项故意五花八门 —— 不只是最强的那几个人能上台，
 * 打得多的、进步快的、爱翻盘的、押得准的，各有各的奖。
 *
 * 口径同排行榜（decidedMatches：打完、分出胜负、没作废、不是友谊赛），
 * 按打完的时间归月，和月度回顾一致。现算不落库。
 *
 * 并列就一起上台（最多三个），不靠名字排序硬挑一个 ——
 * 被字母顺序挤下台的那个人会记一辈子。
 * ------------------------------------------------------------------ */

export type AwardId = 'ironman' | 'improved' | 'duo' | 'comeback' | 'sharpshooter' | 'giant' | 'oracle'

export type Award = {
  id: AwardId
  emoji: string
  title: [string, string]
  /** 得奖的人。组合奖是两个人一组，其他奖一人一组 */
  winners: string[][]
  /** 成绩，按 [中文, English] 写好 */
  value: [string, string]
}

/** 「逆转王」：一局落后几分以上翻盘才算一次 */
export const AWARD_COMEBACK_GAP = 5
/** 「胜率王」至少要打几场 —— 一场全胜的不算 */
export const SHARP_MIN_GAMES = Math.max(RANK_MIN_GAMES, 5)

const at = (m: Match) => m.endedAt ?? m.startedAt ?? 0

/** 群里打过球的月份，新的在前 */
export function clubMonths(matches: Match[]): MonthKey[] {
  const keys = new Map<string, MonthKey>()
  for (const m of decidedMatches(matches)) {
    const k = monthOf(at(m))
    keys.set(`${k.year}-${k.month}`, k)
  }
  return [...keys.values()].sort((a, b) => b.year - a.year || b.month - a.month)
}

/** 分数最高的那几个（并列都要，最多 3 个）；最高分不到 min 就没人得 */
function leaders<K>(tally: Map<K, number>, min = 1): { keys: K[]; score: number } | null {
  let best = -Infinity
  for (const v of tally.values()) best = Math.max(best, v)
  if (!(best >= min)) return null
  const keys = [...tally].filter(([, v]) => v === best).map(([k]) => k)
  return keys.length > 3 ? null : { keys, score: best }
}

const add = <K>(m: Map<K, number>, k: K, n = 1) => m.set(k, (m.get(k) ?? 0) + n)

export function monthlyAwards(
  month: MonthKey,
  matches: Match[],
  predictions: Prediction[] = [],
): Award[] {
  const played = chronological(decidedMatches(matches)).filter((m) => inMonth(at(m), month))
  const outcomes = replayMatches(matches).outcomes

  const games = new Map<string, number>()
  const wins = new Map<string, number>()
  const mmr = new Map<string, number>()
  const duo = new Map<string, number>()
  const comebacks = new Map<string, number>()
  const upsets = new Map<string, number>()
  const oracle = new Map<string, number>()

  for (const m of played) {
    const w = matchWinnerBySets(m)!
    const winners = w === 'A' ? m.teamA : m.teamB
    for (const p of [...m.teamA, ...m.teamB]) {
      add(games, p)
      if (winners.includes(p)) add(wins, p)
    }

    const o = outcomes.get(m.id)
    for (const i of o?.impacts ?? []) add(mmr, i.playerId, i.delta)
    if (o?.upset) for (const p of winners) add(upsets, p)

    if (winners.length === 2) add(duo, [...winners].sort().join('|'))

    for (const g of m.games) {
      const side = g.a > g.b ? 'A' : g.b > g.a ? 'B' : null
      if (!side || maxDeficit(g.points, side) < AWARD_COMEBACK_GAP) continue
      for (const p of side === 'A' ? m.teamA : m.teamB) add(comebacks, p)
    }

    for (const [p, n] of settle(m, predictions)) add(oracle, p, n)
  }

  const rate = new Map<string, number>()
  for (const [p, n] of games) if (n >= SHARP_MIN_GAMES) rate.set(p, (wins.get(p) ?? 0) / n)

  const out: Award[] = []
  const one = (id: AwardId, emoji: string, title: [string, string], tally: Map<string, number>, value: (n: number) => [string, string], min = 1) => {
    const l = leaders(tally, min)
    if (l) out.push({ id, emoji, title, winners: l.keys.map((k) => k.split('|')), value: value(l.score) })
  }

  one('ironman', '🔥', ['铁人奖', 'Iron player'], games, (n) => [`打了 ${n} 场`, `${n} matches`])
  one('improved', '📈', ['最进步奖', 'Most improved'], mmr, (n) => [`积分 +${n}`, `Points +${n}`])
  one('duo', '🤝', ['最佳组合', 'Best duo'], duo, (n) => [`一起赢 ${n} 场`, `${n} wins together`], 2)
  one('comeback', '🔄', ['逆转王', 'Comeback king'], comebacks, (n) => [
    `${n} 次落后 ${AWARD_COMEBACK_GAP} 分以上翻盘`,
    `${n} comebacks from ${AWARD_COMEBACK_GAP}+ down`,
  ])
  const sharp = leaders(rate, 0.0001)
  if (sharp) {
    const p = sharp.keys[0]
    out.push({
      id: 'sharpshooter',
      emoji: '🎯',
      title: ['胜率王', 'Sharpshooter'],
      winners: sharp.keys.map((k) => [k]),
      /* 并列时各人场数可能不同（4/5 和 8/10），那时只写胜率 */
      value:
        sharp.keys.length === 1
          ? [
              `胜率 ${Math.round(sharp.score * 100)}%（${wins.get(p) ?? 0}/${games.get(p)}）`,
              `${Math.round(sharp.score * 100)}% (${wins.get(p) ?? 0}/${games.get(p)})`,
            ]
          : [`胜率 ${Math.round(sharp.score * 100)}%`, `${Math.round(sharp.score * 100)}%`],
    })
  }
  one('giant', '🗡️', ['爆冷王', 'Giant slayer'], upsets, (n) => [`${n} 场以下克上`, `${n} upset wins`])
  one('oracle', '🎲', ['预言家', 'Oracle'], oracle, (n) => [`竞猜赚 ${n} 金币`, `+${n} coins from picks`])

  return out
}
