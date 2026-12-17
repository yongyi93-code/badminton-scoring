import { describe, expect, it } from 'vitest'
import { boxAround, nearbyDuplicate, withinRadius, type Court } from '@/lib/courts'
import { distanceKm } from '@/lib/geocode'

const court = (id: string, lat: number, lng: number): Court => ({
  id,
  created_by: null,
  name: id,
  address: null,
  state: null,
  lat,
  lng,
  court_count: null,
  floor: null,
  access: null,
  facilities: [],
  photos: [],
  note: null,
  created_at: '',
})

/* Bukit Jalil 附近 */
const here = { lat: 3.05104, lng: 101.680089 }

describe('附近球场', () => {
  it('方块框得住半径里的每一个方向', () => {
    const b = boxAround(here, 5)
    for (const [dLat, dLng] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = { lat: here.lat + dLat * (4.9 / 111.32), lng: here.lng + dLng * (4.9 / 111.0) }
      expect(distanceKm(here, p)).toBeLessThan(5)
      expect(p.lat >= b.minLat && p.lat <= b.maxLat && p.lng >= b.minLng && p.lng <= b.maxLng).toBe(true)
    }
  })

  it('只留半径以内的，按远近排（方块四角超出半径的去掉）', () => {
    const b = boxAround(here, 5)
    const list = withinRadius(
      [
        court('far', here.lat + 0.03, here.lng),
        court('near', here.lat + 0.005, here.lng),
        court('corner', b.maxLat - 0.001, b.maxLng - 0.001),
      ],
      here,
      5,
    )
    expect(list.map((c) => c.id)).toEqual(['near', 'far'])
    expect(list[0].km).toBeLessThan(1)
  })

  it('交之前：100 米内已经有球场就提醒', () => {
    const list = [court('a', here.lat + 0.0005, here.lng), court('b', here.lat + 0.01, here.lng)]
    expect(nearbyDuplicate(list, here)?.id).toBe('a')
    expect(nearbyDuplicate([list[1]], here)).toBeNull()
  })
})
