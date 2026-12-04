import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', () => ({ supabase: null }))

import { cleanSay, joinWalk, parseAct, parseBye, parseEmote, parsePos, parseSay, SAY_MAX, walkTopic } from '@/lib/salesWalk'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('walking around the office: every message from another phone is checked', () => {
  it('topic is per office', () => {
    expect(walkTopic('abc')).toBe('sales-walk:abc')
  })

  it('a position needs a real id and numbers inside the office', () => {
    const ok = { id: ID, name: 'Ali', x: 1, y: 3.9, z: -2, yaw: 3.1, moving: true, act: 'wave' }
    expect(parsePos(ok)).toEqual(ok)
    expect(parsePos({ ...ok, act: 'fly' })).toMatchObject({ act: null })
    expect(parsePos({ ...ok, moving: 'yes' })).toMatchObject({ moving: false })
    for (const bad of [
      null,
      'x',
      { ...ok, id: 'nope' },
      { ...ok, x: 1e9 },
      { ...ok, y: Number.NaN },
      { ...ok, z: '1' },
      { ...ok, yaw: Infinity },
    ])
      expect(parsePos(bad)).toBeNull()
    expect(parsePos({ ...ok, name: 'A'.repeat(100) })!.name).toHaveLength(24)
  })

  it('a line is trimmed, control characters dropped, at most SAY_MAX', () => {
    expect(cleanSay('  hi\n\tthere  ')).toBe('hi  there')
    expect(cleanSay('x'.repeat(200))).toHaveLength(SAY_MAX)
    expect([...cleanSay('😀'.repeat(200))]).toHaveLength(SAY_MAX)
    expect(parseSay({ id: ID, text: '  ' })).toBeNull()
    expect(parseSay({ id: ID, text: '<b>hi</b>' })).toEqual({ id: ID, text: '<b>hi</b>' })
  })

  it('only the listed emoji and moves', () => {
    expect(parseEmote({ id: ID, emoji: '👋' })).toEqual({ id: ID, emoji: '👋' })
    expect(parseEmote({ id: ID, emoji: '💩' })).toBeNull()
    expect(parseAct({ id: ID, act: 'dance' })).toEqual({ id: ID, act: 'dance' })
    expect(parseAct({ id: ID, act: 'kick' })).toBeNull()
    expect(parseBye({ id: ID })).toBe(ID)
    expect(parseBye({ id: 1 })).toBeNull()
  })

  it('no cloud → no channel', () => {
    const noop = () => {}
    expect(joinWalk('o', { id: ID, name: 'A' }, { pos: noop, say: noop, emote: noop, act: noop, bye: noop })).toBeNull()
  })
})
