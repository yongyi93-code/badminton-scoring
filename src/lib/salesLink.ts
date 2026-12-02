import { useEffect, useState } from 'react'
import { useNav } from '@/store/useNav'
import { useAuth } from '@/store/useAuth'
import { isSalesLeaderHash, salesCall, type OfficeItem } from '@/lib/sales'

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
  const [pending, setPending] = useState(takePending)
  const signedIn = !!session

  useEffect(() => {
    if (!pending || !signedIn) return
    let alive = true
    try {
      sessionStorage.removeItem(FLAG)
    } catch {
      /* 抹不掉也只是多跳一次 */
    }
    setPending(false)
    void salesCall<{ offices: OfficeItem[] }>('offices', {})
      .then((r) => {
        if (!alive) return
        const own = r.offices.find((o) => o.role === 'leader')
        push(own ? { name: 'salesLeader', officeId: own.id } : { name: 'offices' })
      })
      .catch(() => {
        if (alive) push({ name: 'offices' })
      })
    return () => {
      alive = false
    }
  }, [pending, signedIn, push])
}
