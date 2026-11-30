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

/* ------------------------------------------------------------------ *
 * 钱包开张了没有（服务端 wallet_is_open，见 033 第十三节）
 *
 * App 可能比服务端先上线：033 没跑、函数没部署、开户余额没写的时候，
 * 照钱包那一套走的话人人都是 0 金币、买不了东西，每一场还白叫一次 404。
 * 所以先问一句，只有服务端说开了才用钱包：
 *
 *   open     用钱包（余额、结算、认领、从钱包买）
 *   closed   照旧：本地金币、本地买，不叫结算 / 认领
 *   unknown  还没问到（刚启动、断网）。绑了账号的球员不买（同 offline）；
 *            结算 / 认领不叫 —— 服务端是幂等的，开张后登录补结会补上
 *
 * 见过 open 就记在本机：之后断网启动也照钱包那一套走（不然断网那一会儿
 * 本地买就成了第二个钱包）。服务端明说 closed 才清掉。
 * ------------------------------------------------------------------ */
export type WalletOpen = 'open' | 'closed' | 'unknown'

const OPEN_KEY = 'rally.walletOpen'

function cachedOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(OPEN_KEY) === '1'
  } catch {
    return false
  }
}

let openState: WalletOpen = cachedOpen() ? 'open' : 'unknown'

export function walletOpen(): WalletOpen {
  return openState
}

/**
 * 改开张状态（fetchWalletOpen 和测试用）。open 记进本机；服务端明说 closed
 * 就把本机记的也清掉 —— 服务端才是准的，断网（unknown）时才靠本机记的。
 */
export function setWalletOpen(v: WalletOpen): void {
  openState = v
  try {
    if (v === 'open') globalThis.localStorage?.setItem(OPEN_KEY, '1')
    if (v === 'closed') globalThis.localStorage?.removeItem(OPEN_KEY)
  } catch {
    /* 存不了就只在这一次启动里记着 */
  }
}

/**
 * 问服务端钱包开了没有，结果写进 walletOpen()。
 *
 *   true                         → open
 *   false、或者函数不存在（033 没跑） → closed
 *   断网、5xx                    → 不动（本机记过 open 就还是 open，否则 unknown）
 *
 * 要的是 anon / authenticated 都能执行的 wallet_is_open（033），没登录也能问。
 */
export async function fetchWalletOpen(): Promise<WalletOpen> {
  try {
    const supabase = await cloud()
    if (!supabase) return openState
    const { data, error } = await supabase.rpc('wallet_is_open')
    if (!error) {
      setWalletOpen(data === true ? 'open' : 'closed')
    } else {
      const code = (error as { code?: string }).code
      /* PGRST202 = PostgREST 找不到这个函数；42883 = Postgres 说没有这个函数 */
      if (code === 'PGRST202' || code === '42883') setWalletOpen('closed')
    }
  } catch {
    /* 断网：不动 */
  }
  return openState
}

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
  /* 钱包没开张（或还不知道）：服务端也不会记，不白叫 */
  if (openState !== 'open') return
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
  if (openState !== 'open') return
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
 * 而且账本里还没有 `<matchId>:<playerId>@<endedAt>` 那一笔的
 * （ref 带 endedAt：重开之后再打完是新的一笔，见 wallet-settle）。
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
        (pid) => myPlayerIds.has(pid) && !settledRefs.has(`${m.id}:${pid}@${m.endedAt}`),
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

/** 一次读多少行流水。PostgREST 每次最多回 max-rows（默认 1000），多的悄悄截掉 */
const ENTRY_PAGE = 1000

type EntryRow = { ref: string; created_at: string; note?: { upTo?: unknown } | null }

/**
 * 我的流水里的 ref，和补结从哪一刻算起（firstAt，毫秒）。没有流水时 firstAt 为 null。
 *
 * firstAt = 最早一笔的时间，和开户那一笔的 note.upTo 里更早的那个。
 * 上线脚本的开户那一笔是 --apply 那一刻写的，但 upTo = start_at：
 * start_at 到 --apply 之间打完的场次那时结算什么都没记（还没有开户那一笔），
 * 只按 created_at 算的话补结也够不着它们，就永远丢了。
 *
 * 一页一页读到空页为止（同 clubMatches）：流水多过一页时只读第一页的话，
 * 后面那些 ref 看不见，已经记过的场次每次启动都会白叫一遍。
 */
export async function fetchMyEntries(): Promise<{
  refs: Set<string>
  firstAt: number | null
}> {
  const empty = { refs: new Set<string>(), firstAt: null }
  try {
    const supabase = await cloud()
    if (!supabase) return empty
    const rows: EntryRow[] = []
    for (;;) {
      const { data, error } = await supabase
        .from('wallet_entries')
        .select('ref, created_at, note')
        .order('id')
        .range(rows.length, rows.length + ENTRY_PAGE - 1)
      if (error || !data) return empty
      if (data.length === 0) break
      rows.push(...(data as EntryRow[]))
    }
    return summarize(rows)
  } catch {
    return empty
  }
}

function summarize(rows: EntryRow[]): {
  refs: Set<string>
  firstAt: number | null
} {
  let firstAt: number | null = null
  const earlier = (t: number) => {
    if (Number.isFinite(t) && (firstAt === null || t < firstAt)) firstAt = t
  }
  for (const r of rows) {
    earlier(Date.parse(r.created_at))
    if (r.ref.startsWith('opening:') && typeof r.note?.upTo === 'number') earlier(r.note.upTo)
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
