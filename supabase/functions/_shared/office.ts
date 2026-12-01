/* ------------------------------------------------------------------ *
 * 办公室那三个 Edge Function 共用的纯零件（不碰数据库）
 *
 *   office-register   发钥匙：newKey，库里只存 hashKey(key)
 *   office-earn       马来西亚的月初（myMonthStart）、读事件（parseEvents）
 *   office-wallet     读摆设（parseLayout）
 *
 * 和 coins.ts 一样不引 `npm:` 的东西：vitest 直接载它，测月份交界。
 * 查钥匙要用数据库，在 admin.ts 的 officeOf 里。
 * ------------------------------------------------------------------ */

export const OFFICE_KINDS = ['sale', 'convert', 'commission'] as const
export type OfficeKind = (typeof OFFICE_KINDS)[number]

/** 一次最多报几件事 / 摆几样东西。多了直接 400 */
export const MAX_EVENTS = 200
export const MAX_LAYOUT = 200
const MAX_ROW_ID = 64
/** 一笔佣金金额（RM）的上限。超过的当作报错，悄悄丢掉 */
export const MAX_COMMISSION = 1_000_000

/* ------------------------------------------------------------------ *
 * 马来西亚的「这个月」从哪一刻开始
 *
 * 每月封顶（要是设了）按马来西亚的日历算（UTC+8，没有夏令时）：31 号晚上 23:59
 * 还是上个月，1 号 00:01 就是新的一个月。服务器的时钟是 UTC，所以
 * 先加 8 小时找出马来西亚今天是几月，再把那个月的 1 号 00:00 MYT
 * 换回 UTC。返回 ISO 字符串，直接传给 office_earn 的 timestamptz。
 * ------------------------------------------------------------------ */
const MYT = 8 * 3600_000

export function myMonthStart(now: number): string {
  const local = new Date(now + MYT)
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - MYT).toISOString()
}

/* ------------------------------------------------------------------ *
 * 钥匙：32 个随机字节，base64url。只在注册那一次回给办公室；
 * 库里只存 sha256 的十六进制，查的时候按哈希找，钥匙本身从不落地。
 * ------------------------------------------------------------------ */
export function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export async function hashKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/* ------------------------------------------------------------------ *
 * 办公室报上来的事件
 *
 * 不是数组、或多过 200 件：null（→ 400）。
 * commission 要带 amount（佣金金额，令吉）：有限的数、> 0、<= MAX_COMMISSION，
 * 不然丢掉；sale / convert 的 amount 不看、也不留。
 * 单件不对（kind 认不出、rowId 空的 / 太长 / 不是字符串）：悄悄丢掉，
 * 不算 credited 也不算 capped —— 办公室那边每次都把全部 OK 的行报上来，
 * 一件坏的不该让其余的都进不了账。
 * ------------------------------------------------------------------ */
export type OfficeEvent = { rowId: string; kind: OfficeKind; amount?: number }

export function parseEvents(v: unknown): OfficeEvent[] | null {
  if (!Array.isArray(v) || v.length > MAX_EVENTS) return null
  const out: OfficeEvent[] = []
  for (const it of v) {
    const e = it as { rowId?: unknown; kind?: unknown; amount?: unknown } | null
    if (!e || typeof e !== 'object') continue
    const { rowId, kind } = e
    if (typeof rowId !== 'string' || !rowId || rowId.length > MAX_ROW_ID) continue
    if (!(OFFICE_KINDS as readonly unknown[]).includes(kind)) continue
    if (kind === 'commission') {
      const { amount } = e
      if (typeof amount !== 'number' || !Number.isFinite(amount)) continue
      if (amount <= 0 || amount > MAX_COMMISSION) continue
      out.push({ rowId, kind, amount })
      continue
    }
    out.push({ rowId, kind: kind as OfficeKind })
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 办公室摆设
 *
 * 每一样：{ itemId, x, z, floor: 0|1, rot }，数字都得是有限数。
 * 有一样不对、或多过 200 样：null（→ 400）。只留这五个字段，
 * 多带的不存。「是不是买过的」要查库，在 office-wallet 里。
 * ------------------------------------------------------------------ */
export type LayoutEntry = { itemId: string; x: number; z: number; floor: 0 | 1; rot: number }

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export function parseLayout(v: unknown): LayoutEntry[] | null {
  if (!Array.isArray(v) || v.length > MAX_LAYOUT) return null
  const out: LayoutEntry[] = []
  for (const it of v) {
    const e = it as Record<string, unknown> | null
    if (!e || typeof e !== 'object') return null
    const { itemId, x, z, floor, rot } = e
    if (typeof itemId !== 'string' || !itemId) return null
    if (!finite(x) || !finite(z) || !finite(rot)) return null
    if (floor !== 0 && floor !== 1) return null
    out.push({ itemId, x, z, floor, rot })
  }
  return out
}
