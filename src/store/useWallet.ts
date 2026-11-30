import { create } from 'zustand'
import { useApp } from '@/store/useApp'
import {
  CATCH_UP_CAP,
  fetchBalance,
  fetchMyEntries,
  setSettledHook,
  settleMatch,
  unsettledMatchIds,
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
  const balance = await fetchBalance()
  // 读失败（null）不覆盖已有的数：断网时别把余额闪成空
  if (balance !== null) walletStore.setState({ balance })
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

/** 登录后启动一次：读余额，再把离线时打完的场次补结掉 */
export async function startWallet(uid: string): Promise<void> {
  setSettledHook(() => void refresh())
  walletStore.setState({ uid })
  await refresh()
  const { refs, firstAt } = await fetchMyEntries()
  // 一笔流水都没有：钱包可能还没开张，服务端本来也不会记，不用白跑
  if (firstAt === null) return
  const { matches, players } = useApp.getState()
  const mine = new Set(players.filter((p) => p.ownerId === uid).map((p) => p.id))
  const ids = unsettledMatchIds(matches, mine, refs, firstAt).slice(0, CATCH_UP_CAP)
  for (const id of ids) await settleMatch(id)
}

export function stopWallet(): void {
  setSettledHook(null)
  walletStore.setState({ balance: null, uid: null })
}
