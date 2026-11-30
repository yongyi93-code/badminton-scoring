import { create } from 'zustand'
import { useApp } from '@/store/useApp'
import { itemById } from '@/lib/avatar'
import {
  buyFromWallet,
  CATCH_UP_CAP,
  claimOpening,
  fetchBalance,
  fetchMyEntries,
  fetchOwnedItems,
  fetchWalletOpen,
  setSettledHook,
  settleMatch,
  unsettledMatchIds,
  walletOpen,
  type BuyResult,
} from '@/lib/wallet'

/* ------------------------------------------------------------------ *
 * 钱包余额（给界面用）
 *
 * balance 为 null = 没登录，或者还没读到。界面见到 null 就继续显示
 * 老的本地算法 —— 离线可用是底线，账本读不到不能让金币那一格变空。
 * ------------------------------------------------------------------ */

type WalletState = { balance: number | null; uid: string | null }

export const walletStore = create<WalletState>(() => ({ balance: null, uid: null }))

async function refresh(): Promise<void> {
  const uid = walletStore.getState().uid
  const balance = await fetchBalance()
  // 读失败（null）不覆盖已有的数：断网时别把余额闪成空。
  // 等的这会儿换了账号或登出了，这个数是上一个人的，扔掉
  if (balance !== null && walletStore.getState().uid === uid) {
    walletStore.setState({ balance })
  }
}

/** 组件里用这个 */
export function useWallet(): { balance: number | null; refresh(): Promise<void> } {
  const balance = walletStore((s) => s.balance)
  return { balance, refresh }
}

/**
 * 这个球员的金币该显示多少：是我自己的号、而且钱包余额已经读到，
 * 就用钱包的；否则用调用方给的本地算法数。
 *
 * 钱包是账号级的，别人的角色页不能显示我的余额。
 */
export function useCoinBalance(ownerId: string | null | undefined, local: number): number {
  const balance = walletStore((s) => s.balance)
  const uid = walletStore((s) => s.uid)
  return uid && ownerId === uid && balance !== null ? balance : local
}

/**
 * 买东西走哪条路。
 *
 *   wallet    钱包开张了、我自己的号、余额也读到了：走服务端扣钱包
 *   local     球员没绑账号（代建的球友），或者钱包还没开张（服务端说 closed）：
 *             还是本地那一套 —— 开张之前人人照旧
 *   offline   我自己的号，但钱包还没读到（离线、刚启动、还不知道开没开张）：不买
 *   not-mine  钱包开张了（或还不知道），绑的是别人的账号：不能替他买
 *
 * 钱包开张之后，绑了账号的球员**绝不**走本地：本地买只加 spent、不碰钱包，
 * 钱包读不到的那一会儿就成了第二个花不完的钱包；买下的东西又会
 * 同步上去，服务端把它当成「已经有了」。
 */
export type BuyRoute = 'wallet' | 'local' | 'offline' | 'not-mine'

export function buyRoute(ownerId: string | null | undefined): BuyRoute {
  if (!ownerId) return 'local'
  const open = walletOpen()
  if (open === 'closed') return 'local'
  const { uid, balance } = walletStore.getState()
  if (uid && ownerId !== uid) return 'not-mine'
  return open === 'open' && uid && balance !== null ? 'wallet' : 'offline'
}

/**
 * 从钱包买一件给这个球员。
 *
 * 买到了：放进衣柜、直接穿上（和以前本地买一样省一步），本地的 spent
 * 不动 —— 钱是服务端扣的。再读一次余额（钱不够时也读）。
 * 服务端说「已经有了」：那它在 owned_items 里，衣柜里也该有，补上。
 * 别的原因原样交回界面去显示。
 */
export async function buyWithWallet(playerId: string, itemId: string): Promise<BuyResult> {
  const res = await buyFromWallet(itemId, playerId)
  if (res.ok || res.reason === 'owned') {
    const { grantItems, equipItem } = useApp.getState()
    grantItems(playerId, [itemId])
    const item = itemById(itemId)
    if (res.ok && item) equipItem(playerId, item.slot, itemId)
  }
  /* 钱不够也读一次：界面上那个数可能是旧的，「还差多少」要按真的算 */
  if (res.ok || res.reason === 'money') await refresh()
  return res
}

/**
 * 把 owned_items 并进各个球员的衣柜。
 *
 * 买东西时服务端也会写衣柜，但那一下在扣钱之后、可能没写上；
 * owned_items 才是「买了」的准数。办公室的东西（player_id 为空）不管。
 */
async function mergeOwned(uid: string): Promise<void> {
  const rows = await fetchOwnedItems()
  if (walletStore.getState().uid !== uid) return
  const byPlayer = new Map<string, string[]>()
  for (const r of rows ?? []) {
    if (r.player_id) byPlayer.set(r.player_id, [...(byPlayer.get(r.player_id) ?? []), r.item_id])
  }
  const { grantItems } = useApp.getState()
  for (const [pid, ids] of byPlayer) grantItems(pid, ids)
}

/** 已经为哪个账号启动过。令牌刷新等认证事件会反复进 follow，别每次都补结 */
let startedFor: string | null = null

/** 登录后启动一次：读余额，再把离线时打完的场次补结掉 */
export async function startWallet(uid: string): Promise<void> {
  if (startedFor === uid) return
  startedFor = uid
  setSettledHook(() => void refresh())
  walletStore.setState({ uid, balance: null })
  /*
   * 服务端还没开张（或者问不到）：什么都不做。余额留着 null，界面照旧显示
   * 本地算的金币；不读余额、不认领、不补结 —— 服务端那时本来也不会记。
   */
  if ((await fetchWalletOpen()) !== 'open') return
  if (walletStore.getState().uid !== uid) return
  await refresh()
  await mergeOwned(uid)
  const { refs, firstAt } = await fetchMyEntries()
  const { matches, players } = useApp.getState()
  const mine = new Set(players.filter((p) => p.ownerId === uid).map((p) => p.id))
  /*
   * 认领时那一下 wallet-claim 失败了（离线、5xx、推不上去）就没有别处会再叫：
   * 账上还没有 opening:<pid> 的我的球员，这里补叫。要在补结之前 ——
   * 认领记下它算过哪几场，补结才知道那几场别再记。服务端是一次性的、
   * 没开张也什么都不写，所以放在下面「一笔流水都没有」那一句前面。
   */
  for (const pid of mine) {
    if (walletStore.getState().uid !== uid) return
    if (!refs.has(`opening:${pid}`)) await claimOpening(pid)
  }
  // 一笔流水都没有：钱包可能还没开张，服务端本来也不会记，不用白跑
  if (firstAt === null) return
  const ids = unsettledMatchIds(matches, mine, refs, firstAt).slice(0, CATCH_UP_CAP)
  for (const id of ids) {
    if (walletStore.getState().uid !== uid) return // 中途换号或登出了
    await settleMatch(id)
  }
}

export function stopWallet(): void {
  startedFor = null
  setSettledHook(null)
  walletStore.setState({ balance: null, uid: null })
}
