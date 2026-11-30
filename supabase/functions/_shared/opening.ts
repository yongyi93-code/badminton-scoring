/* ------------------------------------------------------------------ *
 * 开户余额：钱包开张那一刻，每个人手上原来有多少金币
 *
 * 钱包上线以前，金币是 App 从比赛记录重放出来的（赚了多少 − 花了多少）。
 * 开张时把这个数原样搬进账本，一个球员一笔：
 *
 *   source = 'opening_balance'   ref = 'opening:<playerId>'
 *   note   = { playerId, upTo }  —— upTo 之前（endedAt < upTo）打完的场次都算在这一笔里
 *            wallet-claim 还多记 matchIds：它真看见、真算进去的那几场
 *
 * 两个地方写这一笔，算法是同一份（下面的 openingBalances）：
 *
 *   scripts/wallet-opening.ts   上线那一次，upTo = wallet_config.start_at，
 *                               给当时**有主**的球员
 *   wallet-claim                之后才有主的球员（认领那一刻），upTo = 现在
 *
 * ref 一个球员只有一个，所以两边谁先写谁算，后来的什么都不写。
 * wallet-settle 看到这一笔，就知道哪些场次已经算过了，不会再记一次
 * （有 matchIds 按 matchIds，没有就按 upTo，见那边的 openingState）。
 * 还没有这一笔的球员，wallet-settle 一场都不记：等认领一起算，免得同一场记两次。
 *
 * 和 coins.ts 一样只引同目录的东西：Deno 的 wallet-claim、Node 跑的脚本、
 * vitest 三边都要载它。
 * ------------------------------------------------------------------ */

import { balanceOf, decidedMatches, replayMatches, type Match } from './coins.ts'

export const OPENING_SOURCE = 'opening_balance'

export const openingRef = (playerId: string) => `opening:${playerId}`

/**
 * wallet_config.start_at 存的值 → 毫秒。null = 钱包还没开张。
 *
 * 存的是 JSON：数字就是毫秒（和 endedAt 同一个刻度）；
 * 也认 ISO 字符串，部署时手填一个日期比算毫秒数顺手。
 */
export function parseStartAt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return null
}

/**
 * 这一场算不算进 upTo 之前。
 *
 * 用的是 chronological 排序的同一个时间（endedAt，没有就 startedAt）：
 * 这样「之前」的场次正好是重放顺序的一个前缀，算出来的金币就是
 * 重放走到 upTo 那一刻的数，和之后 wallet-settle 一场一场记的接得上。
 * 没有 endedAt 的老场次 wallet-settle 永远不记，所以只能在这里算。
 */
const before = (m: Match, upTo: number) => (m.endedAt ?? m.startedAt ?? 0) < upTo

/**
 * 这个球员在 upTo 之前打的那几场 —— 开户那一笔算进去的就是它们。
 *
 * wallet-claim 把它记在 note.matchIds 里，wallet-settle 只挡这几场：
 * 认领那一刻还没推上来的场次（别人的手机晚同步、手机时钟比服务器慢），
 * endedAt 虽然早于 upTo，但认领根本没看见，得照常记。
 */
export const countedMatchIds = (matches: Match[], playerId: string, upTo: number): string[] =>
  /*
   * 和 replayMatches 记钱的是同一批：decidedMatches（打完分出胜负、没作废、
   * 不是友谊赛）。那一刻还在打的、作废着的没算钱，不能记进来 ——
   * 不然它后来打完 / 恢复，settle 以为算过了，这个球员就永远拿不到。
   */
  decidedMatches(matches.filter((m) => before(m, upTo)))
    .filter((m) => m.teamA.includes(playerId) || m.teamB.includes(playerId))
    .map((m) => m.id)

/**
 * 每个账号开户时该有多少。
 *
 *   players       球员（已经去掉删了的）。没有 ownerId 的不进结果
 *   matchesByClub 群 → 这个群的比赛（已经去掉删了的）。每个群各重放一遍，
 *                 一个球员在几个群的重放里都有份就加起来 —— 和
 *                 wallet-settle 按「这一场所在的群」重放、一场一场记是同一个账
 *   avatars       球员 id → 角色档案（spent = 用本地金币花掉的）
 *   upTo          只算 upTo 之前打完的
 *
 * 一个球员的数 = balanceOf(角色, 金币) = max(0, 金币 − 花掉的)，和 App 原来
 * 显示的那个数是同一个函数。同一个账号的几个球员（不同的群）加起来。
 * perPlayer 里 0 也留着：那一笔照样要写，占住 ref（见 wallet-claim）。
 */
export function openingBalances(
  players: { id: string; ownerId?: string | null }[],
  matchesByClub: Map<string, Match[]>,
  avatars: Map<string, { spent?: number }>,
  upTo: number,
): Map<string, { amount: number; perPlayer: Record<string, number> }> {
  const owned = players.filter((p) => typeof p.ownerId === 'string' && p.ownerId)
  const want = new Set(owned.map((p) => p.id))

  const coins = new Map<string, number>()
  for (const matches of matchesByClub.values()) {
    const { progress } = replayMatches(matches.filter((m) => before(m, upTo)))
    for (const [pid, p] of progress) {
      if (want.has(pid)) coins.set(pid, (coins.get(pid) ?? 0) + p.coins)
    }
  }

  const out = new Map<string, { amount: number; perPlayer: Record<string, number> }>()
  for (const p of owned) {
    const uid = p.ownerId as string
    const amount = balanceOf(avatars.get(p.id), coins.get(p.id) ?? 0)
    const acc = out.get(uid) ?? { amount: 0, perPlayer: {} }
    acc.amount += amount
    acc.perPlayer[p.id] = amount
    out.set(uid, acc)
  }
  return out
}

/**
 * 是不是 uuid 的样子。
 *
 * 球员的 ownerId 是群里任何一个成员都写得动的，可能是乱码。wallet_entries.uid
 * 是 uuid 列、有外键 —— 一个不是 uuid 的 ownerId 混进一批 insert，整批都失败。
 * 所以 wallet-settle 和上线脚本写之前先挑掉，再问 wallet_known_users（033）
 * 哪些真有账号。
 */
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
