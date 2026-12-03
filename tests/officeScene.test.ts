import { describe, expect, it } from 'vitest'
import { humansOf, softwareRenderer, toOfficeState } from '@/lib/officeScene'

describe('toOfficeState', () => {
  it('turns scene_state into the shape the 3D scene expects', () => {
    expect(toOfficeState({ agents: { pa: 'working', accountant: 'done' } })).toEqual({
      agents: { pa: { state: 'working' }, accountant: { state: 'done' } },
      chat: [],
    })
  })
  it('null or odd input gives no agents (they idle)', () => {
    expect(toOfficeState(null)).toEqual({ agents: {}, chat: [] })
    expect(toOfficeState({ agents: [] })).toEqual({ agents: {}, chat: [] })
    expect(toOfficeState({ agents: { pa: 'dancing', x: 3 } })).toEqual({ agents: {}, chat: [] })
  })
})

describe('humansOf', () => {
  it('only seated people, nameless ones get the fallback', () => {
    const seats = [
      { seat: 1, name: 'Ali', me: false },
      { seat: 2, name: null, me: false },
      { seat: 3, name: '', me: true },
    ]
    expect(humansOf(seats, 'Someone')).toEqual([
      { seat: 1, name: 'Ali', me: false },
      { seat: 3, name: 'Someone', me: true },
    ])
  })
})

describe('softwareRenderer', () => {
  it('spots CPU-only renderers (no GPU: cloud PCs, VMs, remote desktop)', () => {
    expect(softwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true)
    expect(softwareRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true)
    expect(softwareRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(true)
  })
  it('leaves real GPUs alone', () => {
    expect(softwareRenderer('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false)
    expect(softwareRenderer('Apple GPU')).toBe(false)
    expect(softwareRenderer('Adreno (TM) 650')).toBe(false)
    expect(softwareRenderer('')).toBe(false)
  })
})
