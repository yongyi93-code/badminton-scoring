import { describe, expect, it, vi } from 'vitest'
import { bestOf, locateBest, type Fix } from '@/lib/locate'
import { stateOf, stateOfPostcode } from '@/lib/region'
import { reverseText } from '@/lib/geocode'

/* ------------------------------------------------------------------ *
 * 位置准不准
 * ------------------------------------------------------------------ */

/** 假的 geolocation：按顺序吐出几个读数 */
function fakeGeo(readings: Partial<Fix>[], opts: { deny?: boolean } = {}) {
  const cleared: number[] = []
  const geo = {
    watchPosition: (ok: PositionCallback, fail?: PositionErrorCallback | null) => {
      if (opts.deny) {
        setTimeout(() => fail?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError), 0)
        return 1
      }
      readings.forEach((r, i) =>
        setTimeout(
          () =>
            ok({
              coords: { latitude: r.lat, longitude: r.lng, accuracy: r.accuracy },
            } as GeolocationPosition),
          (i + 1) * 100,
        ),
      )
      return 1
    },
    clearWatch: (id: number) => cleared.push(id),
  } as unknown as Geolocation
  return { geo, cleared }
}

describe('定位：收几秒，留最准的', () => {
  it('从几个读数里挑误差最小的', () => {
    expect(bestOf([{ lat: 1, lng: 1, accuracy: 300 }, { lat: 2, lng: 2, accuracy: 25 }])?.lat).toBe(2)
    expect(bestOf([])).toBeNull()
  })

  it('第一个读数偏得远，等到更准的那个才交出来', async () => {
    vi.useFakeTimers()
    const { geo, cleared } = fakeGeo([
      { lat: 3.1, lng: 101.6, accuracy: 400 },
      { lat: 3.2, lng: 101.7, accuracy: 60 },
      { lat: 3.3, lng: 101.8, accuracy: 15 },
    ])
    const progress: number[] = []
    const p = locateBest({ geo, onProgress: (f) => progress.push(f.accuracy) })
    await vi.advanceTimersByTimeAsync(400)
    const f = await p
    expect(f).toEqual({ lat: 3.3, lng: 101.8, accuracy: 15 })
    expect(progress).toEqual([400, 60, 15])
    expect(cleared).toEqual([1])
    vi.useRealTimers()
  })

  it('一直不够准：到点交出目前最好的', async () => {
    vi.useFakeTimers()
    const { geo } = fakeGeo([
      { lat: 3.1, lng: 101.6, accuracy: 400 },
      { lat: 3.2, lng: 101.7, accuracy: 90 },
    ])
    const p = locateBest({ geo, maxWait: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect((await p).accuracy).toBe(90)
    vi.useRealTimers()
  })

  it('被拒绝就立刻失败', async () => {
    const { geo } = fakeGeo([], { deny: true })
    await expect(locateBest({ geo, maxWait: 5000 })).rejects.toBe('denied')
  })
})

describe('州：邮编优先，文字取最靠后的', () => {
  it('邮编对应的州', () => {
    expect(stateOfPostcode('57000')).toBe('kl') // Bukit Jalil
    expect(stateOfPostcode('47301')).toBe('selangor') // Petaling Jaya
    expect(stateOfPostcode('68000')).toBe('selangor') // Ampang
    expect(stateOfPostcode('62000')).toBe('putrajaya')
    expect(stateOfPostcode('81200')).toBe('johor')
    expect(stateOfPostcode('88000')).toBe('sabah')
    expect(stateOfPostcode('03000')).toBeNull()
  })

  it('路名里的州名不再误判', () => {
    expect(stateOf('12, Jalan Perak, Kuala Lumpur')).toBe('kl')
    expect(stateOf('Jalan Kedah, George Town, Penang')).toBe('penang')
  })

  it('有邮编就以邮编为准，门牌五位数不干扰', () => {
    expect(stateOf('Lot 12345, Jalan Perak, 50450 Kuala Lumpur')).toBe('kl')
    expect(stateOf('Jalan Cheras, 56000')).toBe('kl')
    expect(stateOf('Jalan Cheras, 43200 Cheras, Selangor')).toBe('selangor')
  })

  it('Cheras 不再写死成雪兰莪；Klang 不会被当成 KL', () => {
    expect(stateOf('Taman Connaught, Cheras')).toBeNull()
    expect(stateOf('Jalan Meru, Klang')).toBe('selangor')
  })

  it('原来认得的照样认得', () => {
    expect(stateOf('Petaling Jaya')).toBe('selangor')
    expect(stateOf('雪兰莪八打灵')).toBe('selangor')
    expect(stateOf('Jalan Insan')).toBeNull()
  })
})

describe('坐标反查州', () => {
  it('反查结果拼成一行，交给 stateOf', () => {
    const json = { features: [{ properties: { postcode: '57000', city: 'Kuala Lumpur', state: 'Kuala Lumpur' } }] }
    expect(stateOf(reverseText(json))).toBe('kl')
    expect(reverseText({})).toBe('')
  })
})
