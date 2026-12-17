import { pick } from './i18n'
import { supabase } from './supabase'
import { photoPath, shrinkImage, checkFile } from './photo'
import { distanceKm } from './geocode'

/* ------------------------------------------------------------------ *
 * 附近球场（supabase/033-courts.sql）
 *
 * 大家一起维护的公开球场目录：人在球场里拍照、打 GPS 交上来，
 * 别人按「离我几公里」搜。和球群自己记的 venue 是两回事 ——
 * 那个按球群隔离，这个谁都看得到。
 *
 * 搜索分两步：先用经纬度框出一个方块让数据库筛（有索引），
 * 再在这边算真正的距离、去掉方块四角那些超出半径的、按远近排。
 * ------------------------------------------------------------------ */

export type Floor = 'wood' | 'pvc' | 'cement' | 'other'
export type Access = 'free' | 'pay' | 'members'

export type Court = {
  id: string
  created_by: string | null
  name: string
  address: string | null
  state: string | null
  lat: number
  lng: number
  court_count: number | null
  floor: Floor | null
  access: Access | null
  facilities: string[]
  photos: string[]
  note: string | null
  created_at: string
}

export type CourtDraft = Omit<Court, 'id' | 'created_by' | 'created_at'>

export const FLOOR_LABELS: Record<Floor, [string, string]> = {
  wood: ['木地板', 'Wooden'],
  pvc: ['胶地（PVC）', 'PVC mat'],
  cement: ['水泥地', 'Cement'],
  other: ['其他', 'Other'],
}

export const ACCESS_LABELS: Record<Access, [string, string]> = {
  free: ['免费', 'Free'],
  pay: ['按时收费', 'Pay per hour'],
  members: ['会员制', 'Members only'],
}

/** 设施。顺序就是界面上的顺序 */
export const FACILITIES: { id: string; label: [string, string] }[] = [
  { id: 'aircon', label: ['冷气', 'Air-con'] },
  { id: 'parking', label: ['停车场', 'Parking'] },
  { id: 'toilet', label: ['厕所', 'Toilets'] },
  { id: 'shower', label: ['冲凉房', 'Showers'] },
  { id: 'shop', label: ['卖球 / 小卖部', 'Shuttles / shop'] },
  { id: 'water', label: ['饮水', 'Drinking water'] },
  { id: 'rental', label: ['租球拍', 'Racket rental'] },
  { id: 'stringing', label: ['穿线', 'Stringing'] },
]

export const RADII = [2, 5, 10, 20] as const
export const MAX_PHOTOS = 3
/** 照片长边压到多少。球场照要看得清场地，比头像大得多 */
export const COURT_PHOTO_BOX = 1280

/** 交之前提醒「附近已经有一个了」的距离 */
export const DUPLICATE_METERS = 100

export type WithDistance = Court & { km: number }

/** 以 center 为中心、半径 km 的经纬度方块（给数据库先粗筛） */
export function boxAround(center: { lat: number; lng: number }, km: number) {
  const dLat = km / 111.32
  const dLng = km / (111.32 * Math.max(0.01, Math.cos((center.lat * Math.PI) / 180)))
  return {
    minLat: center.lat - dLat,
    maxLat: center.lat + dLat,
    minLng: center.lng - dLng,
    maxLng: center.lng + dLng,
  }
}

/** 在半径内的、按远近排好。纯函数，好测 */
export function withinRadius(
  courts: Court[],
  center: { lat: number; lng: number },
  km: number,
): WithDistance[] {
  return courts
    .map((c) => ({ ...c, km: distanceKm(center, c) }))
    .filter((c) => c.km <= km)
    .sort((a, b) => a.km - b.km)
}

/** 交之前：这个点附近是不是已经有人交过了 */
export function nearbyDuplicate(
  courts: Court[],
  at: { lat: number; lng: number },
  meters = DUPLICATE_METERS,
): Court | null {
  let best: { c: Court; d: number } | null = null
  for (const c of courts) {
    const d = distanceKm(at, c) * 1000
    if (d <= meters && (!best || d < best.d)) best = { c, d }
  }
  return best?.c ?? null
}

export const courtPhotoUrl = (path: string): string | null =>
  supabase ? supabase.storage.from('court-photos').getPublicUrl(path).data.publicUrl : null

const noCloud = () => pick('还没接云端，球场目录用不了', 'Cloud is not set up — the court directory is unavailable')

function readable(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('relation') && m.includes('does not exist')) {
    return pick('云端还没有球场这张表（033 那段 SQL 还没跑）', 'The courts table does not exist yet (run 033)')
  }
  if (m.includes('row-level security') || m.includes('permission denied')) {
    return pick('没有权限 —— 先登录', 'Not allowed — please sign in first')
  }
  if (m.includes('failed to fetch') || m.includes('network')) {
    return pick('连不上网络，等一下再试', 'No connection — try again in a moment')
  }
  return message
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** 搜某个点附近的球场 */
export async function courtsNear(
  center: { lat: number; lng: number },
  km: number,
): Promise<Result<WithDistance[]>> {
  if (!supabase) return { ok: false, error: noCloud() }
  const b = boxAround(center, km)
  const { data, error } = await supabase
    .from('courts')
    .select('*')
    .gte('lat', b.minLat)
    .lte('lat', b.maxLat)
    .gte('lng', b.minLng)
    .lte('lng', b.maxLng)
    .limit(300)
  if (error) return { ok: false, error: readable(error.message) }
  return { ok: true, value: withinRadius((data ?? []) as Court[], center, km) }
}

/** 压一张球场照片并传上去，返回 Storage 里的路径 */
export async function uploadCourtPhoto(file: File): Promise<Result<string>> {
  if (!supabase) return { ok: false, error: noCloud() }
  const bad = checkFile(file)
  if (bad) return { ok: false, error: bad }
  const { data: auth } = await supabase.auth.getSession()
  const uid = auth.session?.user.id
  if (!uid) return { ok: false, error: pick('先登录才能传照片', 'Sign in to upload photos') }
  try {
    /* 画到画布上再导出：EXIF（包括相机记的拍摄地点）一起去掉，只留像素 */
    const small = await shrinkImage(file, { box: COURT_PHOTO_BOX, square: false, quality: 0.8 })
    const path = photoPath(uid, small.type)
    const up = await supabase.storage.from('court-photos').upload(path, small, {
      contentType: small.type,
      upsert: false,
    })
    if (up.error) return { ok: false, error: readable(up.error.message) }
    return { ok: true, value: path }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** 删掉传上去但最后没用上的照片（交之前取消、换掉的那几张） */
export async function removeCourtPhotos(paths: string[]): Promise<void> {
  if (!supabase || paths.length === 0) return
  await supabase.storage.from('court-photos').remove(paths)
}

export async function submitCourt(draft: CourtDraft): Promise<Result<Court>> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { data, error } = await supabase.from('courts').insert(draft).select('*').single()
  if (error) return { ok: false, error: readable(error.message) }
  return { ok: true, value: data as Court }
}

export async function updateCourt(id: string, patch: Partial<CourtDraft>): Promise<Result<Court>> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { data, error } = await supabase.from('courts').update(patch).eq('id', id).select('*').single()
  if (error) return { ok: false, error: readable(error.message) }
  return { ok: true, value: data as Court }
}

export async function deleteCourt(court: Court): Promise<Result<null>> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.from('courts').delete().eq('id', court.id)
  if (error) return { ok: false, error: readable(error.message) }
  await removeCourtPhotos(court.photos)
  return { ok: true, value: null }
}
