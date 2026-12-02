import type { Match, Player } from '@/types'
import { isGuestId } from '@/types'

/* ------------------------------------------------------------------ *
 * 认领别人帮你加的名字
 *
 * 没装 App 的人来打球，有账号的人会先帮他加一个名字、帮他记分。
 * 等他自己注册了，要能把那个名字认回来 —— 不然他之前打的那些分
 * 留在一个没人要的名字下面，排行榜上同一个人变成两个。
 *
 * 两种情况：
 *
 *   还没建过自己   直接认领：那个名字从此就是他的账号。
 *   已经建过自己   合并：把那个名字下的所有比分、球局并进他现在的
 *                 名字，旧名字收起来。
 *
 * 能认领的只有「无主」的名字（没被任何账号认领过）。
 * ------------------------------------------------------------------ */

/** 名单上能认领的那些：没人认领、没退群、不是友谊赛的客队 */
export function claimable(players: Player[], meId: string | null): Player[] {
  return players.filter(
    (p) => !p.ownerId && !p.archived && !p.mergedInto && !isGuestId(p.id) && p.id !== meId,
  )
}

/** 这个人打过几场（作废的不算）。名单上标出来，帮人认出哪个是自己 */
export function gamesOf(playerId: string, matches: Match[]): number {
  return matches.filter(
    (m) => !m.voidedAt && (m.teamA.includes(playerId) || m.teamB.includes(playerId)),
  ).length
}

/**
 * 两个人在同一场比赛里出现过 —— 那就不可能是同一个人。
 *
 * 认错人最常见的样子：挑了一个同场打过球的球友的名字。
 * 这种情况合并下去，一场比赛里会出现两个「我」，所以直接拦住。
 */
export function playedTogether(a: string, b: string, matches: Match[]): number {
  return matches.filter((m) => {
    const all = [...m.teamA, ...m.teamB]
    return all.includes(a) && all.includes(b)
  }).length
}

/**
 * 把一份数据里所有等于 from 的字符串换成 to。
 *
 * 不去一栏一栏点名（teamA、teamB、playerIds、paidPlayerIds、
 * scoreOk、发球站位……）：球员 id 散在十几个地方，以后还会再加，
 * 点名迟早漏一个，漏掉的那一处就成了指向一个已经收起来的名字。
 * id 是随机生成的长串，不会和别的值撞上，所以整份扫一遍是安全的。
 *
 * 字符串数组换完去重：同一场球局里两个名字都出现过时
 * （比如出席名单），合完只该剩一个。
 * 没变的部分原样返回同一个对象 —— 同步那一层按内容比，
 * 少一份新对象就少一次没必要的比较。
 */
export function replaceId<T>(value: T, from: string, to: string): T {
  if (typeof value === 'string') return (value === from ? to : value) as T
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((v) => {
      const n = replaceId(v, from, to)
      if (n !== v) changed = true
      return n
    })
    if (!changed) return value
    if (out.every((v) => typeof v === 'string')) {
      return [...new Set(out as string[])] as T
    }
    return out as T
  }
  if (value && typeof value === 'object') {
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const n = replaceId(v, from, to)
      if (n !== v) changed = true
      out[k] = n
    }
    return (changed ? out : value) as T
  }
  return value
}
