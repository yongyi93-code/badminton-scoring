import { useEffect } from 'react'
import { useNav } from '@/store/useNav'

/* ------------------------------------------------------------------ *
 * 点通知之后落在哪一屏
 *
 * 推送里带着一个地址（notify-social 发的是 ./#friends）。它要在
 * 两种完全不同的情形下都管用，而这两种情形走的是两条路：
 *
 *   App 没开   系统新开一个窗口，地址里带着 #friends —— 启动时读一次
 *   App 开着   Service Worker 只能把它调到前台，停在他离开时那一屏。
 *              所以 SW 还会往页面喊一句「去这儿」，这里接住
 *
 * 少了第二条的后果不是报错，是「点了有人给你发消息，落回昨晚的
 * 记分板」—— 看起来像通知点错了。
 *
 * 为什么只认 #friends 而不做一套真正的地址路由：这个 App 的界面栈
 * 在内存里，不在地址栏。为了一条通知把整套路由改成地址驱动，
 * 是拿一个大改动换一个小便利。要认的地址多起来再说。
 * ------------------------------------------------------------------ */

/**
 * 认得出来的那几个去处。认不出来的一律不动，停在原地。
 *
 * reports 放在前面单独判，不跟 friends 抢 —— 两个词没有公共子串，
 * 但顺序写反过一次就是另一回事了，所以各判各的。
 */
export function routeForHash(hash: string): 'friends' | 'reports' | 'feedback' | null {
  if (hash.includes('reports')) return 'reports'
  if (hash.includes('feedback')) return 'feedback'
  return hash.includes('friends') ? 'friends' : null
}

/**
 * 隐私政策 / 服务条款的公开网址：rallybadminton.com/#privacy、#terms。
 *
 * Google 登录要求在它的后台填这两个网址（Branding 页），而 App 的界面栈
 * 在内存里、没有地址 —— 所以认这两个 hash，打开就落在那一页，没登录也看得到。
 * 要整段完全相等才认：别的回调（#access_token=…）里可能碰巧带着这几个字母。
 */
export function legalTabForHash(hash: string): 'privacy' | 'terms' | null {
  const h = hash.replace(/^#\/?/, '').toLowerCase()
  return h === 'privacy' ? 'privacy' : h === 'terms' ? 'terms' : null
}

/**
 * 把地址栏那截 #friends 抹掉。
 *
 * 不抹的话刷新一次又跳一次好友页 —— 人明明在记分，刷新之后
 * 莫名其妙被带走，而且怎么都回不去。
 */
function scrubHash(): void {
  try {
    if (!window.location.hash) return
    const url = new URL(window.location.href)
    url.hash = ''
    history.replaceState(history.state, '', url.toString())
  } catch {
    /* 抹不掉也不影响用 */
  }
}

export function useOpenFromPush(): void {
  const push = useNav((s) => s.push)

  useEffect(() => {
    /* 冷启动：地址里带着就跳一次，然后把它抹掉 */
    const first = routeForHash(window.location.hash)
    const legal = legalTabForHash(window.location.hash)
    if (first) {
      push({ name: first })
      scrubHash()
    } else if (legal) {
      /* 不抹 hash：这是一个可以分享、可以收藏的公开网址 */
      push({ name: 'legal', tab: legal })
    }

    /* 已经开着：Service Worker 喊一声，这里接住 */
    const sw = navigator.serviceWorker
    if (!sw) return
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null
      if (data?.type !== 'rally-navigate') return
      const to = routeForHash(data.url ?? '')
      if (to) push({ name: to })
    }
    sw.addEventListener('message', onMessage)
    return () => sw.removeEventListener('message', onMessage)
  }, [push])
}
