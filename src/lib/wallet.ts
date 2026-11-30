import type { Match } from '@/types'
import { decidedMatches } from '@/lib/ranking'

/* ------------------------------------------------------------------ *
 * 金币账本（客户端这一半）
 *
 * 钱以前只活在手机里；现在账在服务端（wallet_entries，见
 * supabase/033-wallet.sql），这里只做三件事：
 *   · 一场球打完 / 作废 / 恢复之后，告诉 wallet-settle 去结这一场
 *   · 启动时补结：手机离线时打完的场次，回来再结
 *   · 读余额和流水
 *
 * 结算函数是幂等的，所以这里宁可多叫一次也不漏 —— 叫多了只是
 * 一次什么都不写的往返。
 * ------------------------------------------------------------------ */

/*
 * supabase / errorlog / sync 都是用到才 import：useApp 要引这个文件，
 * 而它们一加载就碰 window / 建客户端 —— 不该让每个只用 store 的地方都背上。
 */
const cloud = async () => (await import('@/lib/supabase')).supabase

/** 一次启动最多补结多少场。只是给手机的请求数封顶，服务端本来就不会重复记 */
export const CATCH_UP_CAP = 50

/** 结算完成后的回调（useWallet 挂上来刷新余额）。不直接 import 它，免得绕成环 */
let onSettled: (() => void) | null = null
export function setSettledHook(fn: (() => void) | null): void {
  onSettled = fn
}

/**
 * 让服务端结这一场。发了就不管，出错只进 errorlog，从不往外抛 ——
 * 记账失败是小事，不能让「点打完」卡住。
 */
export async function settleMatch(matchId: string): Promise<void> {
  try {
    const supabase = await cloud()
    if (!supabase) return
    const { data } = await supabase.auth.getSession()
    if (!data.session) return
    /*
     * 服务端是回数据库读这个群的比赛重放的，所以这一场得先推上去，
     * 不然它看到的还是没打完的老样子。
     */
    const { flushNow } = await import('@/lib/sync')
    await flushNow()
    const res = await supabase.functions.invoke('wallet-settle', { body: { matchId } })
    if (res.error) throw res.error
    onSettled?.()
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    const { report } = await import('@/lib/errorlog')
    void report(`wallet-settle: ${err.message}`, err.stack ?? '')
  }
}

/**
 * 一个球员刚写上 ownerId：让服务端把它原来的金币记进新主人的钱包
 * （wallet-claim，开户余额那一笔）。和 settleMatch 一样发了就不管、
 * 出错只进 errorlog。服务端是一次性的，叫多了只是什么都不写。
 */
export async function claimOpening(playerId: string): Promise<void> {
  try {
    const supabase = await cloud()
    if (!supabase) return
    const { data } = await supabase.auth.getSession()
    if (!data.session) return
    /* 服务端看的是云端那一份球员的 ownerId，所以先把这次盖章推上去 */
    const { flushNow } = await import('@/lib/sync')
    await flushNow()
    const res = await supabase.functions.invoke('wallet-claim', { body: { playerId } })
    if (res.error) throw res.error
    onSettled?.()
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    const { report } = await import('@/lib/errorlog')
    void report(`wallet-claim: ${err.message}`, err.stack ?? '')
  }
}

/**
 * 哪些比赛该补结：我的球员打的、分出了胜负、不早于 startAt、
 * 而且账本里还没有 `<matchId>:<playerId>` 那一笔的。
 *
 * 新的排在前面 —— 补结有上限，该先保最近的。
 */
export function unsettledMatchIds(
  matches: Match[],
  myPlayerIds: Set<string>,
  settledRefs: Set<string>,
  startAt: number,
): string[] {
  return decidedMatches(matches)
    .filter((m) => (m.endedAt ?? 0) >= startAt)
    .filter((m) =>
      [...m.teamA, ...m.teamB].some(
        (pid) => myPlayerIds.has(pid) && !settledRefs.has(`${m.id}:${pid}`),
      ),
    )
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .map((m) => m.id)
}

/** 我的余额。没有账本行（还没开张 / 还没赚过）当 0；读不到返回 null */
export async function fetchBalance(): Promise<number | null> {
  try {
    const supabase = await cloud()
    if (!supabase) return null
    const { data, error } = await supabase
      .from('wallet_balances')
      .select('balance')
      .maybeSingle()
    if (error) return null
    return Number((data as { balance?: number } | null)?.balance ?? 0)
  } catch {
    return null
  }
}

/** 我的流水里的 ref 和最早一笔的时间（毫秒）。没有流水时 firstAt 为 null */
export async function fetchMyEntries(): Promise<{
  refs: Set<string>
  firstAt: number | null
}> {
  const empty = { refs: new Set<string>(), firstAt: null }
  try {
    const supabase = await cloud()
    if (!supabase) return empty
    const { data, error } = await supabase
      .from('wallet_entries')
      .select('ref, created_at')
    if (error || !data) return empty
    return summarize(data as { ref: string; created_at: string }[])
  } catch {
    return empty
  }
}

function summarize(rows: { ref: string; created_at: string }[]): {
  refs: Set<string>
  firstAt: number | null
} {
  let firstAt: number | null = null
  for (const r of rows) {
    const t = Date.parse(r.created_at)
    if (!Number.isNaN(t) && (firstAt === null || t < firstAt)) firstAt = t
  }
  return { refs: new Set(rows.map((r) => r.ref)), firstAt }
}

/* ------------------------------------------------------------------ *
 * 商店：从钱包买（wallet-buy）
 *
 * 价钱、段位、钱够不够全由服务端定 —— 这边只把「买哪件、给谁买」
 * 送上去，再把它说的原因交回界面。
 * ------------------------------------------------------------------ */

export type BuyFail = 'money' | 'level' | 'owned' | 'not-yours' | 'item' | 'error'
export type BuyResult = { ok: true; balance: number | null } | { ok: false; reason: BuyFail }

const KNOWN: BuyFail[] = ['money', 'level', 'owned', 'not-yours', 'item']

/**
 * 非 2xx 的时候 supabase-js 的 error.message 永远是一句没用的
 * 「non-2xx status code」，真正的原因在响应体的 error 里（同 account.ts）。
 */
async function buyFailOf(error: unknown): Promise<BuyFail | null> {
  const ctx = (error as { context?: unknown } | null)?.context
  if (!(ctx instanceof Response)) return null
  try {
    const said = ((await ctx.json()) as { error?: unknown })?.error
    return KNOWN.find((k) => k === said) ?? null
  } catch {
    return null
  }
}

export async function buyFromWallet(itemId: string, playerId: string): Promise<BuyResult> {
  try {
    const supabase = await cloud()
    if (!supabase) return { ok: false, reason: 'error' }
    /*
     * 服务端要回数据库看这个球员是不是你的、角色衣柜里有什么，
     * 所以先把本机还没推上去的推完（刚建的角色就是这种）
     */
    const { flushNow } = await import('@/lib/sync')
    await flushNow()
    const { data, error } = await supabase.functions.invoke('wallet-buy', {
      body: { itemId, playerId },
    })
    if (error) {
      const reason = await buyFailOf(error)
      if (reason) return { ok: false, reason }
      throw error
    }
    const balance = (data as { balance?: unknown } | null)?.balance
    return { ok: true, balance: typeof balance === 'number' ? balance : null }
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    const { report } = await import('@/lib/errorlog')
    void report(`wallet-buy: ${err.message}`, err.stack ?? '')
    return { ok: false, reason: 'error' }
  }
}

/** 我买过的东西（owned_items）。读不到当没有 —— 衣柜里本来的照样在 */
export async function fetchOwnedItems(): Promise<{ item_id: string; player_id: string | null }[]> {
  try {
    const supabase = await cloud()
    if (!supabase) return []
    const { data, error } = await supabase.from('owned_items').select('item_id, player_id')
    if (error || !data) return []
    return data as { item_id: string; player_id: string | null }[]
  } catch {
    return []
  }
}
