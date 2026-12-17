/* ------------------------------------------------------------------ *
 * 拿一个准的定位
 *
 * 原来是 getCurrentPosition 拿到第一个读数就用。问题在于第一个读数
 * 往往是最差的那个：手机先用 Wi-Fi / 基站给一个几百米误差的「大概」，
 * GPS 要过几秒才锁上卫星。人站在球馆里按一下，拿到的是隔壁街。
 *
 * 现在改成连续收几秒（watchPosition），留误差最小的那个：
 *   · 收到误差 ≤ GOOD_ENOUGH 米的读数就提前收工 —— 已经够准了，别让人干等
 *   · 最多等 MAX_WAIT 毫秒，到点就交出目前最好的那个
 *   · 一个都没收到才算失败
 * ------------------------------------------------------------------ */

export type Fix = { lat: number; lng: number; accuracy: number }

/** 误差这么小就够了，不用再等 */
export const GOOD_ENOUGH = 20
/** 最多等多久 */
export const MAX_WAIT = 12000
/** 误差超过这个数，界面上要提醒「不太准」 */
export const POOR_ACCURACY = 100

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

/** 几个读数里挑最准的那个。纯函数，单独拿出来好测 */
export function bestOf(fixes: Fix[]): Fix | null {
  let best: Fix | null = null
  for (const f of fixes) {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng) || !Number.isFinite(f.accuracy)) continue
    if (!best || f.accuracy < best.accuracy) best = f
  }
  return best
}

export type LocateError = 'denied' | 'unavailable' | 'unsupported'

/**
 * 连续收几秒定位，交出最准的一个。
 *
 * onProgress 每收到一个更准的读数就叫一次 —— 界面上可以边收边显示
 * 「误差约 80 米…35 米…」，人知道它在变准，就愿意多等两秒。
 */
export function locateBest(
  opts: {
    maxWait?: number
    goodEnough?: number
    onProgress?: (best: Fix) => void
    geo?: Geolocation
  } = {},
): Promise<Fix> {
  const geo = opts.geo ?? (typeof navigator !== 'undefined' ? navigator.geolocation : undefined)
  const maxWait = opts.maxWait ?? MAX_WAIT
  const goodEnough = opts.goodEnough ?? GOOD_ENOUGH
  return new Promise((resolve, reject) => {
    if (!geo) {
      reject('unsupported' satisfies LocateError)
      return
    }
    let best: Fix | null = null
    let done = false
    let watchId: number | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const finish = (err?: LocateError) => {
      if (done) return
      done = true
      if (watchId !== null) geo.clearWatch(watchId)
      if (timer) clearTimeout(timer)
      if (best) resolve(best)
      else reject(err ?? ('unavailable' satisfies LocateError))
    }

    watchId = geo.watchPosition(
      (pos) => {
        const f: Fix = {
          lat: round6(pos.coords.latitude),
          lng: round6(pos.coords.longitude),
          accuracy: Math.round(pos.coords.accuracy),
        }
        const next = bestOf(best ? [best, f] : [f])
        if (next && next !== best) {
          best = next
          opts.onProgress?.(best)
        }
        if (best && best.accuracy <= goodEnough) finish()
      },
      (err) => {
        /*
         * 被拒绝就立刻收工；别的错（一时没信号）先不急，
         * 等到点再说 —— 也许下一秒就有了。
         */
        if (err.code === err.PERMISSION_DENIED) finish('denied')
      },
      /* maximumAge 0：不要手机缓存里那个几分钟前、可能在别处的位置 */
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxWait },
    )
    timer = setTimeout(() => finish('unavailable'), maxWait)
  })
}
