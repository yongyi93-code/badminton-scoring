/* ------------------------------------------------------------------ *
 * 销售室的「叮」：池子里来了新顾客时响一声（WebAudio，不用下载声音文件）。
 *
 * 浏览器只在人碰过页面之后才让出声：unlockAudio() 要在点击 / 按键里叫。
 * 静音存在这台机器的 localStorage（拿不到就当没静音，页面照常）。
 * ------------------------------------------------------------------ */

const KEY = 'rally.sales.mute'

export function isMuted(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function setMuted(v: boolean): void {
  try {
    localStorage.setItem(KEY, v ? '1' : '0')
  } catch {
    /* 存不了就只是这一次 */
  }
}

let ctx: AudioContext | null = null

/** 在人碰页面的那一下叫：建好（或叫醒）声音 */
export function unlockAudio(): void {
  try {
    if (!ctx) {
      const C =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!C) return
      ctx = new C()
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  } catch {
    ctx = null
  }
}

/** 短短的两声「叮」。没解锁、静音了就不响 */
export function beep(): void {
  if (!ctx || ctx.state !== 'running' || isMuted()) return
  try {
    const t0 = ctx.currentTime
    for (const [at, hz] of [
      [0, 880],
      [0.18, 1175],
    ] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.0001, t0 + at)
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.16)
      osc.connect(gain).connect(ctx.destination)
      osc.start(t0 + at)
      osc.stop(t0 + at + 0.18)
    }
  } catch {
    /* 响不了不要紧 */
  }
}
