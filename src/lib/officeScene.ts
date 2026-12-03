import type { SeatItem } from '@/lib/sales'

/* ------------------------------------------------------------------ *
 * 销售室 → 3D 场景的几件小事（纯函数，不碰 three.js，方便测）。
 * ------------------------------------------------------------------ */

const STATES = new Set(['working', 'idle', 'done', 'error'])

/**
 * office.scene_state（{ agents: { id: 'working' | … } }，可能是 null 或者乱的）
 * → 场景 update() 要的样子（{ agents: { id: { state } }, chat: [] }）。
 * 认不得的状态丢掉，场景会当成 idle。
 */
export function toOfficeState(scene: object | null): { agents: Record<string, { state: string }>; chat: [] } {
  const raw = (scene as { agents?: unknown } | null)?.agents
  const agents: Record<string, { state: string }> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, st] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof st === 'string' && STATES.has(st)) agents[id] = { state: st }
    }
  }
  return { agents, chat: [] }
}

/** 坐着的人 → setHumans()：空座位不画；有人但没名字的显示 someone */
export function humansOf(seats: SeatItem[], someone: string): { seat: number; name: string; me: boolean }[] {
  return seats.filter((s) => s.name !== null).map((s) => ({ seat: s.seat, name: s.name || someone, me: s.me }))
}

/** 显卡名字像是用 CPU 硬画的（没有显卡的云端电脑、虚拟机、远程桌面） */
export function softwareRenderer(name: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(name)
}

/**
 * 这台机器画得了 WebGL 吗（画不了就用座位格子）。
 *
 * 没有显卡、只能用 CPU 硬画的也算画不了：3D 办公室在那种机器上会把整页拖卡
 * （测试时在一台 2 核、没显卡的云端电脑上，点按钮都要等）。
 * failIfMajorPerformanceCaveat 让浏览器在要退回软件渲染时直接不给上下文；
 * 有的浏览器不理这个旗子，所以再看一眼显卡的名字。
 */
export function webglOk(): boolean {
  try {
    const c = document.createElement('canvas')
    const opts = { failIfMajorPerformanceCaveat: true }
    const gl = (c.getContext('webgl2', opts) ?? c.getContext('webgl', opts)) as WebGLRenderingContext | null
    if (!gl) return false
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? '') : ''
    gl.getExtension('WEBGL_lose_context')?.loseContext() // 只是问问，别占着一个上下文
    return !softwareRenderer(name)
  } catch {
    return false
  }
}
