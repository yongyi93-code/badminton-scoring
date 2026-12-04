import { supabase } from '@/lib/supabase'

/* ------------------------------------------------------------------ *
 * 在办公室里走来走去：同一间办公室的人互相看得到
 *
 * Supabase Realtime 的私有频道 sales-walk:<office id>（036 第九段：只有组长和
 * 没被移除、没过期的成员进得了）。走的人一秒几次广播自己的位置；表情、动作、
 * 一句话也是广播。什么都不存，关掉就没了。
 *
 * 收到的东西都是别的手机发的：每一条都先过 parse*，不对的丢掉。
 * 名字也是对方自己报的（同一间办公室的人才发得进来）。
 * ------------------------------------------------------------------ */

export const WALK_EMOJIS = ['👋', '😀', '😂', '👍', '❤️', '🎉', '☕', '🙏'] as const
export const WALK_ACTS = ['wave', 'dance', 'jump', 'sit'] as const
export type WalkAct = (typeof WALK_ACTS)[number]
export const SAY_MAX = 80

export type WalkPos = {
  id: string
  name: string
  x: number
  y: number
  z: number
  yaw: number
  moving: boolean
  act: WalkAct | null
}

export const walkTopic = (officeId: string) => `sales-walk:${officeId}`

const ID = /^[0-9a-f-]{36}$/i
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const isAct = (v: unknown): v is WalkAct => typeof v === 'string' && (WALK_ACTS as readonly string[]).includes(v)
const obj = (p: unknown): Record<string, unknown> | null => (p && typeof p === 'object' ? (p as Record<string, unknown>) : null)
const idOf = (p: Record<string, unknown> | null) => (p && typeof p.id === 'string' && ID.test(p.id) ? p.id : null)

/** 控制字符、换行、分段符：一句话里不要（画出来会乱） */
const isControl = (c: number) => c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029

/** 一句话：去掉控制字符和前后空白，最多 SAY_MAX 个字 */
export function cleanSay(text: unknown): string {
  const plain = [...String(text ?? '')].map((ch) => (isControl(ch.codePointAt(0) ?? 0) ? ' ' : ch)).join('')
  return [...plain.trim()].slice(0, SAY_MAX).join('')
}

export function parsePos(payload: unknown): WalkPos | null {
  const p = obj(payload)
  const id = idOf(p)
  if (!p || !id) return null
  if (!num(p.x, -60, 60) || !num(p.y, -1, 6) || !num(p.z, -60, 80) || !num(p.yaw, -100, 100)) return null
  return {
    id,
    name: cleanSay(p.name).slice(0, 24),
    x: p.x as number,
    y: p.y as number,
    z: p.z as number,
    yaw: p.yaw as number,
    moving: p.moving === true,
    act: isAct(p.act) ? p.act : null,
  }
}

export function parseSay(payload: unknown): { id: string; text: string } | null {
  const p = obj(payload)
  const id = idOf(p)
  const text = cleanSay(p?.text)
  return id && text ? { id, text } : null
}

export function parseEmote(payload: unknown): { id: string; emoji: string } | null {
  const p = obj(payload)
  const id = idOf(p)
  const e = p?.emoji
  return id && typeof e === 'string' && (WALK_EMOJIS as readonly string[]).includes(e) ? { id, emoji: e } : null
}

export function parseAct(payload: unknown): { id: string; act: WalkAct } | null {
  const p = obj(payload)
  const id = idOf(p)
  return id && isAct(p?.act) ? { id, act: p!.act as WalkAct } : null
}

export function parseBye(payload: unknown): string | null {
  return idOf(obj(payload))
}

export type WalkHandlers = {
  pos: (p: WalkPos) => void
  say: (id: string, text: string) => void
  emote: (id: string, emoji: string) => void
  act: (id: string, act: WalkAct) => void
  bye: (id: string) => void
}

export type WalkLink = {
  sendPos: (p: Omit<WalkPos, 'id' | 'name'>) => void
  say: (text: string) => void
  emote: (emoji: string) => void
  act: (act: WalkAct) => void
  bye: () => void
  close: () => void
}

/** 进这间办公室的频道。没有云端 → null。自己发的自己收不到（自己的画面直接画） */
export function joinWalk(officeId: string, me: { id: string; name: string }, on: WalkHandlers): WalkLink | null {
  const sb = supabase
  if (!sb) return null
  const ch = sb.channel(walkTopic(officeId), { config: { private: true, broadcast: { self: false } } })
  const take =
    <T,>(parse: (p: unknown) => T | null, use: (v: T) => void) =>
    ({ payload }: { payload: unknown }) => {
      const v = parse(payload)
      if (v !== null && (v as { id?: string }).id !== me.id && v !== me.id) use(v)
    }
  ch.on('broadcast', { event: 'pos' }, take(parsePos, on.pos))
  ch.on('broadcast', { event: 'say' }, take(parseSay, (v) => on.say(v.id, v.text)))
  ch.on('broadcast', { event: 'emote' }, take(parseEmote, (v) => on.emote(v.id, v.emoji)))
  ch.on('broadcast', { event: 'act' }, take(parseAct, (v) => on.act(v.id, v.act)))
  ch.on('broadcast', { event: 'bye' }, take(parseBye, on.bye))
  let open = false
  void sb.realtime
    .setAuth()
    .catch(() => {})
    .then(() => ch.subscribe((status) => (open = status === 'SUBSCRIBED')))
  const send = (event: string, payload: Record<string, unknown>) => {
    if (!open) return
    void ch.send({ type: 'broadcast', event, payload: { ...payload, id: me.id } }).catch(() => {})
  }
  return {
    sendPos: (p) => send('pos', { ...p, name: me.name }),
    say: (text) => {
      const s = cleanSay(text)
      if (s) send('say', { text: s })
    },
    emote: (emoji) => send('emote', { emoji }),
    act: (act) => send('act', { act }),
    bye: () => send('bye', {}),
    close: () => {
      open = false
      void sb.removeChannel(ch)
    },
  }
}
