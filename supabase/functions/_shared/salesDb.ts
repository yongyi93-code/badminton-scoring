/* ------------------------------------------------------------------ *
 * 销售部（sales 函数）查库的零件：办公室、成员、座位、线索怎么读，
 * 谁算组长 / 成员，给客户端的短错误码（Fail）。
 *
 * 从 sales/index.ts 拆出来只是为了那个文件不太长；Task 4 也可以用。
 * ------------------------------------------------------------------ */

import { describe, type Admin } from './admin.ts'
import { SEATS } from './sales.ts'
import { unseal } from './seal.ts'
import type { LeadRow } from './salesSweep.ts'

/** 给客户端的错：状态码 + 短代码。别的异常一律 500 server */
export class Fail {
  constructor(
    public status: number,
    public code: string,
  ) {}
}
export const fail = (status: number, code: string): never => {
  throw new Fail(status, code)
}

export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

export const iso = (t: number) => new Date(t).toISOString()

export function check<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}：${res.error.message}`)
  return res.data
}

/** 解不开的密文不该把整屏弄挂：记日志、当作没有 */
export async function open(s: unknown, key: string): Promise<string | null> {
  if (typeof s !== 'string' || !s) return null
  try {
    return await unseal(s, key)
  } catch (e) {
    console.error('解不开密文:', describe(e))
    return null
  }
}

export type OfficeRow = {
  id: string
  owner_uid: string
  name: string | null
  scene_state: unknown
  legacy_full?: boolean | null
}
export type MemberRow = {
  office_id: string
  uid: string
  display_name: string
  removed_at: string | null
  /** part time：组长发临时 link 进来的，到 expires_at 就停 */
  parttime?: boolean | null
  expires_at?: string | null
}

/** part time 过期了没有（full time 永远不过期） */
export function expiredAt(m: { expires_at?: string | null } | null, now: number): boolean {
  if (!m?.expires_at) return false
  const t = Date.parse(m.expires_at)
  return Number.isFinite(t) && now >= t
}
export type SeatRow = { office_id: string; seat: number; uid: string; last_seen: string; last_active: string }

export async function officeById(admin: Admin, id: string): Promise<OfficeRow | null> {
  return check(
    await admin.from('offices').select('id, owner_uid, name, scene_state, legacy_full').eq('id', id).maybeSingle(),
    '读办公室失败',
  ) as OfficeRow | null
}

export async function ownedOffice(admin: Admin, uid: string): Promise<OfficeRow | null> {
  return check(
    await admin.from('offices').select('id, owner_uid, name, scene_state, legacy_full').eq('owner_uid', uid).maybeSingle(),
    '读办公室失败',
  ) as OfficeRow | null
}

/** 一页一页读完（PostgREST 一次最多回 1000 行，多的会悄悄截掉）。page 要带固定的 order */
export async function readAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  what: string,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const rows = (check(await page(from, from + 999), what) ?? []) as T[]
    out.push(...rows)
    if (rows.length < 1000) return out
  }
}

export async function membersOf(admin: Admin, officeId: string): Promise<MemberRow[]> {
  return (check(
    await admin
      .from('office_members')
      .select('office_id, uid, display_name, removed_at, parttime, expires_at')
      .eq('office_id', officeId),
    '读成员失败',
  ) ?? []) as MemberRow[]
}

export type Role = 'leader' | 'agent'

/**
 * 我在这间办公室是什么（组长 / 成员 / 都不是，被移出的算不是），顺便带回办公室那一行。
 * 办公室和成员行同时读：一趟来回，不是两趟。
 */
export async function memberOf(
  admin: Admin,
  officeId: string,
  uid: string,
): Promise<{ role: Role | null; office: OfficeRow | null; expired?: boolean }> {
  const [office, m] = await Promise.all([
    officeById(admin, officeId),
    admin
      .from('office_members')
      .select('removed_at, expires_at')
      .eq('office_id', officeId)
      .eq('uid', uid)
      .maybeSingle()
      .then((r) => check(r, '读成员失败') as { removed_at: string | null; expires_at?: string | null } | null),
  ])
  if (!office) return { role: null, office: null }
  if (office.owner_uid === uid) return { role: 'leader', office }
  /* part time 的 link 过期了：不再是成员（扫的时候才会真的移出，这里先挡住） */
  if (m && expiredAt(m, Date.now())) return { role: null, office, expired: true }
  return { role: m && !m.removed_at ? 'agent' : null, office }
}

/** 组长 / 成员 / 都不是。被移出的算不是 */
export async function roleIn(admin: Admin, officeId: string, uid: string): Promise<Role | null> {
  return (await memberOf(admin, officeId, uid)).role
}

export async function requireMember(admin: Admin, officeId: string, uid: string) {
  return (await requireMemberOffice(admin, officeId, uid)).role
}

/** 同 requireMember，再带回办公室那一行（后面要用组长是谁、场景的，不用再读一次） */
export async function requireMemberOffice(
  admin: Admin,
  officeId: string,
  uid: string,
): Promise<{ role: Role; office: OfficeRow }> {
  const r = await memberOf(admin, officeId, uid)
  if (r.expired) fail(403, 'expired')
  if (!r.role || !r.office) fail(403, 'not-member')
  return r as { role: Role; office: OfficeRow }
}

export async function seatOf(admin: Admin, uid: string): Promise<SeatRow | null> {
  return check(
    await admin.from('sales_seats').select('office_id, seat, uid, last_seen, last_active').eq('uid', uid).maybeSingle(),
    '读座位失败',
  ) as SeatRow | null
}

export async function seatsIn(admin: Admin, officeId: string): Promise<SeatRow[]> {
  return (check(
    await admin.from('sales_seats').select('office_id, seat, uid, last_seen, last_active').eq('office_id', officeId),
    '读座位失败',
  ) ?? []) as SeatRow[]
}

export async function leadById(admin: Admin, id: string): Promise<LeadRow | null> {
  const r = check(
    await admin.from('sales_leads').select('*').eq('id', id).eq('purged', false).maybeSingle(),
    '读线索失败',
  ) as LeadRow | null
  return r
}

/** 6 个座位，空的 name = null */
export function seatList(seats: SeatRow[], names: Map<string, string>) {
  return Array.from({ length: SEATS }, (_, i) => {
    const s = seats.find((x) => Number(x.seat) === i + 1)
    return { seat: i + 1, uid: s?.uid ?? null, name: s ? (names.get(s.uid) ?? '') : null }
  })
}

export const nameMap = (members: MemberRow[]) => new Map(members.map((m) => [m.uid, m.display_name]))
