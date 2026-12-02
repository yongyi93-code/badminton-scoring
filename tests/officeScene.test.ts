import { describe, expect, it } from 'vitest'
import { humansOf, toOfficeState } from '@/lib/officeScene'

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
