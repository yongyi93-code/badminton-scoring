import { useEffect, useRef } from 'react'

/**
 * 页面看得见的时候每 ms 毫秒叫一次 fn（开始时先叫一次）；
 * 页面藏起来或组件卸载就停，回到前台立刻补叫一次再接着转。
 */
export function useVisiblePoll(fn: () => void, ms: number): void {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null
    const start = () => {
      if (timer === null) timer = setInterval(() => ref.current(), ms)
    }
    const stop = () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    }
    const onVisible = () => {
      if (document.hidden) {
        stop()
      } else {
        ref.current()
        start()
      }
    }
    if (!document.hidden) {
      ref.current()
      start()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [ms])
}
