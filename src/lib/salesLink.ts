import { useEffect, useRef } from 'react'
import { useNav } from '@/store/useNav'
import { useAuth } from '@/store/useAuth'
import { isSalesLeaderHash, leaderLinkRoute, salesCall, type OfficeItem } from '@/lib/sales'

/* ------------------------------------------------------------------ *
 * #/sales-leader：办公室页面里的「去组长页」链接
 *
 * 登录之后打开我自己当组长的那间办公室的组长页；我没有（还没连办公室）
 * 就落在办公室列表。
 *
 * 地址栏那截要抹掉（刷新不再跳），所以把「有这回事」记在 sessionStorage ——
 * 登录要拐几道弯，页面也可能重载。它和 openFromPush 是两条互不相干的路：
 * 那边只认 friends / reports / feedback，认不出这一条，也就不会碰它。
 * ------------------------------------------------------------------ */

const FLAG = 'rally.salesLeaderLink'

function takePending(): boolean {
  try {
    if (typeof window === 'undefined') return false
    if (isSalesLeaderHash(window.location.hash)) {
      sessionStorage.setItem(FLAG, '1')
      const url = new URL(window.location.href)
      url.hash = ''
      history.replaceState(history.state, '', url.toString())
    }
    return sessionStorage.getItem(FLAG) === '1'
  } catch {
    return isSalesLeaderHash(typeof window !== 'undefined' ? window.location.hash : '')
  }
}

export function useSalesLeaderLink(): void {
  const { session } = useAuth()
  const push = useNav((s) => s.push)
  /*
   * 用 ref，不用 state：把「用掉了」写进 state 会让这个 effect 自己重跑，
   * 清理函数在请求回来之前就把它判成作废，链接永远不跳（上一版的 bug）。
   */
  const pending = useRef<boolean | null>(null)
  if (pending.current === null) pending.current = takePending()
  const signedIn = !!session

  useEffect(() => {
    if (!pending.current || !signedIn) return
    pending.current = false
    try {
      sessionStorage.removeItem(FLAG)
    } catch {
      /* 抹不掉也只是多跳一次 */
    }
    void salesCall<{ offices: OfficeItem[] }>('offices', {})
      .then((r) => push(leaderLinkRoute(r.offices)))
      .catch(() => push({ name: 'offices' }))
  }, [signedIn, push])
}
