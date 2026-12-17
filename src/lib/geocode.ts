import { pick } from './i18n'

/* ------------------------------------------------------------------ *
 * 地址搜索（边打边跳建议）
 *
 * 用 Photon —— komoot 基于 OpenStreetMap 数据的搜索服务。选它的理由
 * 和选地图一样：不要 API key、不要绑信用卡、不按次收费。而且它本来
 * 就是为「输入框边打边给建议」设计的；Nominatim 的使用条款明确
 * 不鼓励拿来做自动补全。
 *
 * 一箭双雕：选中一条建议，地址和坐标一起有了 —— 在这之前，坐标只能
 * 靠人站在球馆里按定位，或者自己去地图上复制。
 *
 * 但它是个免费的公共服务，没有任何保证。所以这里的每一处失败都是
 * 静默的：搜不到、连不上、超时，一律不挡着人手打地址。搜索是加分项，
 * 不是必经之路。
 * ------------------------------------------------------------------ */

export type Place = {
  /** 地点名字，例如「Twin Ark Badminton」。可能为空 */
  name: string
  /** 拼好的一行地址 */
  address: string
  lat: number
  lng: number
  /** 两位国家码（'MY'）。服务端没给就是 undefined */
  cc?: string
}

/**
 * 把服务端回的东西转成我们要的形状。
 *
 * 认两种形状，不是为了通用，是为了不把整件事押在「我记对了返回格式」上：
 *
 *   GeoJSON（Photon）    { features: [{ geometry: { coordinates: [经度, 纬度] }, properties: {…} }] }
 *   一个数组（Nominatim）[{ lat, lon, display_name, name }]
 *
 * 沙箱连不上那两个服务，这个函数是照着它们的文档写的 —— 万一有出入，
 * 认两种至少让「另一种也能用」，而不是整个功能悄悄地什么都不返回。
 *
 * 注意 GeoJSON 的坐标是「经度在前」，和人念的顺序相反。这一处写反了
 * 不会报错，只会把马来西亚的球馆标到索马里外海去。
 */
export function parsePlaces(json: unknown): Place[] {
  const rows: unknown[] = Array.isArray(json)
    ? json
    : Array.isArray((json as { features?: unknown[] })?.features)
      ? (json as { features: unknown[] }).features
      : []

  const out: Place[] = []
  for (const row of rows) {
    const r = row as Record<string, unknown>
    const props = (r.properties ?? r) as Record<string, unknown>
    const geo = r.geometry as { coordinates?: unknown[] } | undefined

    let lat: number, lng: number
    if (Array.isArray(geo?.coordinates) && geo.coordinates.length >= 2) {
      // GeoJSON：经度在前
      lng = Number(geo.coordinates[0])
      lat = Number(geo.coordinates[1])
    } else {
      lat = Number(props.lat)
      lng = Number(props.lon ?? props.lng)
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue

    const name = String(props.name ?? '').trim()
    const address =
      typeof props.display_name === 'string'
        ? props.display_name
        : [
            [props.housenumber, props.street].filter(Boolean).join(' '),
            props.district,
            props.postcode,
            props.city,
            props.state,
            props.country,
          ]
            .map((x) => (typeof x === 'string' ? x.trim() : ''))
            .filter(Boolean)
            .join(', ')

    // 名字和地址都空的条目没有任何用，扔掉
    if (!name && !address) continue
    /*
     * 国家码。这是整条链上最靠得住的一个信号 ——
     * 「这条结果在不在马来西亚」，不用算距离也不用猜。
     * 服务端不给就是 undefined，那种条目当「不知道」处理，不误杀。
     */
    const cc = String(props.countrycode ?? '').trim().toUpperCase() || undefined
    out.push({ name, address, lat, lng, cc })
  }
  return out
}

/** 地球上两点之间大概多少公里。够用就行，不追求测绘级精度 */
export function distanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * 按离参考点的远近重排。
 *
 * 为什么不只靠服务端的 lat/lon 偏好：那是个「尽量」，实测过一次
 * 打「Sport arena」回来的是俄罗斯、意大利、匈牙利、立陶宛、奥地利 ——
 * 一条马来西亚的都没有。服务端偏不偏是它的事，近的排前面这件事
 * 我们自己做得了，就自己做。
 *
 * 只重排不删：万一这个人真的在国外，或者要找的球馆确实远，
 * 删掉就等于告诉他「没有」，那是撒谎。近的浮上来就够了。
 */
export function byDistance(places: Place[], near?: { lat: number; lng: number }): Place[] {
  if (!near) return places
  return [...places].sort((a, b) => distanceKm(a, near) - distanceKm(b, near))
}

/*
 * 一个人还没标过任何球馆时，拿什么当参考点。
 *
 * 吉隆坡。这个 App 现在的用户全在马来西亚 —— 与其不给参考点、
 * 让全世界的同名场馆按字母顺序糊上来，不如给一个大概率没错的。
 *
 * 而且它会自己变准：这个人只要标过一个球馆、或者按过一次定位，
 * 后面就用真的位置了（见 lastNear）。
 */
export const FALLBACK_NEAR = { lat: 3.139, lng: 101.6869 }

/** 这个 App 现在服务的国家 */
export const HOME_CC = 'MY'

/**
 * 马来西亚大致的四至：西经 99.6、南纬 0.85、东经 119.35、北纬 7.45。
 *
 * 半岛加沙巴砂拉越都框得住，宽出去一点没关系 —— 这是给搜索用的
 * 偏好框，不是国界，宁可框大也别把玻璃市或者山打根切掉。
 */
export const HOME_BBOX = '99.6,0.85,119.35,7.45'

/**
 * 把本国的挪到前面。
 *
 * 这一条是照着一份真实的投诉加的：人在马来西亚，输一个球馆名，
 * 跳出来的是英国。原来那套只做了两件事 —— 给服务端一个「尽量靠近
 * 这里」的参考点，以及把回来的结果按距离重排。
 *
 * 两件都不够：参考点是「尽量」，服务端可以完全不理；而按距离重排，
 * 在十条结果全是英国的时候只是把十条英国的排了个序。
 *
 * 所以这里改成按国家分两拨。**只重排不删**，理由和距离那条一样：
 * 万一他真要找国外那个馆，删掉就等于告诉他「没有」，那是撒谎。
 * 国家码拿不到的条目（服务端没给）算「不知道」，跟在本国的后面、
 * 排在明确是外国的前面 —— 不知道不该被当成外国。
 */
export function homeFirst(places: Place[], cc = HOME_CC): Place[] {
  const rank = (p: Place) => (p.cc === cc ? 0 : p.cc ? 2 : 1)
  return [...places].sort((a, b) => rank(a) - rank(b))
}

const NEAR_KEY = 'rally-last-near'

/** 记下这台手机最后一次知道自己在哪，之后搜索拿它当参考点 */
export function rememberNear(at: { lat: number; lng: number }) {
  try {
    localStorage.setItem(NEAR_KEY, JSON.stringify(at))
  } catch {
    // 隐私模式下写不进去，那就算了 —— 还有兜底的参考点
  }
}

export function lastNear(): { lat: number; lng: number } | null {
  try {
    const raw = localStorage.getItem(NEAR_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as { lat?: unknown; lng?: unknown }
    const lat = Number(v.lat)
    const lng = Number(v.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
    return { lat, lng }
  } catch {
    return null
  }
}

export type SearchOutcome =
  | { ok: true; places: Place[] }
  | { ok: false; error: string }

/** 太短的词搜出来全是噪音，也白白把人的每一次按键都发出去 */
export const MIN_QUERY = 3

/**
 * 搜地址。
 *
 * near 是「往哪儿偏」—— 传了的话，同名的地方优先给附近那个。
 * 传球群里已经标过的某个球馆的坐标就行，不用问人要定位。
 */
export async function searchPlaces(
  query: string,
  opts: { near?: { lat: number; lng: number }; signal?: AbortSignal } = {},
): Promise<SearchOutcome> {
  const q = query.trim()
  if (q.length < MIN_QUERY) return { ok: true, places: [] }

  /*
   * 多要一些回来（10 条），自己重排完只显示前几条。
   * 只要 5 条的话，那 5 条可能一条近的都没有 —— 排序也就无从排起。
   */
  const near = opts.near ?? FALLBACK_NEAR

  /**
   * 拼一次请求。
   *
   * box = true 时多带一个马来西亚的四至，让服务端先把范围收住。
   * 收不住的时候（这个免费实例的版本不一定认 bbox）还有客户端那两层
   * 兜着：homeFirst 按国家排，byDistance 按远近排。
   */
  const build = (box: boolean) => {
    const url = new URL('https://photon.komoot.io/api/')
    url.searchParams.set('q', q)
    url.searchParams.set('limit', '10')
    url.searchParams.set('lat', String(near.lat))
    url.searchParams.set('lon', String(near.lng))
    /*
     * 把「靠近这个点」这件事加重。
     *
     * 默认值很轻（0.2），轻到几乎不起作用 —— 实测打一个通用的名字
     * 回来的全是欧洲。这个服务的取值是 0~1，往上拉就是更看重距离。
     */
    url.searchParams.set('location_bias_scale', '0.9')
    if (box) url.searchParams.set('bbox', HOME_BBOX)
    return url
  }

  try {
    /*
     * 自己兜一个超时。这是个免费的公共服务，慢下来的时候会很慢，
     * 而一个吊在那儿转圈的建议列表比没有建议还烦。
     */
    const ctrl = new AbortController()
    const cut = setTimeout(() => ctrl.abort(), 6000)
    /*
     * 手工把外面那个取消信号接过来，不用 AbortSignal.any()。
     *
     * any() 是很新的东西（Safari 17.4 才有），而马来西亚球场上
     * 大把是撑了好几年的旧 iPhone —— 在那些机器上它会直接抛错，
     * 而这一段是在一个「本来就该悄悄失败」的功能里，抛出来就是
     * 一个没人看得懂的红字。两行代码换掉整类兼容问题。
     */
    const onOuter = () => ctrl.abort()
    opts.signal?.addEventListener('abort', onOuter)

    const ask = async (box: boolean) => {
      const res = await fetch(build(box), { signal: ctrl.signal })
      if (!res.ok) throw new Error(String(res.status))
      return parsePlaces(await res.json())
    }

    let places: Place[]
    try {
      /*
       * 先在马来西亚境内找。找不到再把框去掉重找一次。
       *
       * 这个顺序是关键：反过来（先全世界、再筛）就会出现「明明有
       * 十条结果，筛完一条不剩」；而先收窄、空了才放开，最坏情况
       * 也只是多一次请求，换来的是绝大多数人第一次就搜对。
       *
       * 放开那一次仍然会经过 homeFirst 和 byDistance，所以就算
       * 真去了国外，本国的那几条还是在最前面。
       */
      places = await ask(true)
      if (places.length === 0) places = await ask(false)
    } finally {
      clearTimeout(cut)
      opts.signal?.removeEventListener('abort', onOuter)
    }

    /*
     * 两层重排，顺序不能反：**先按远近，再按国家**。
     *
     * sort 是稳定的，所以后跑的那一轮说了算 —— 国家是硬条件
     * （在不在马来西亚），距离是软条件（同在国内时哪个更近）。
     * 反过来的话，一个在英国但「碰巧」排前面的会盖过吉隆坡的。
     */
    return { ok: true, places: homeFirst(byDistance(places, near)).slice(0, 6) }
  } catch (e) {
    // 主动取消（人又打了一个字）不是错误，别把它显示出来
    if (e instanceof DOMException && e.name === 'AbortError') {
      return { ok: true, places: [] }
    }
    return { ok: false, error: pick('地址搜索暂时用不了', 'Address search is unavailable') }
  }
}

/* ------------------------------------------------------------------ *
 * 坐标 → 州
 *
 * 地址里认不出州的时候（只写了「Jalan 2/3, Taman Bunga」），用坐标去
 * Photon 的反查接口问一句这儿是哪。回来的 state / postcode / city 拼成
 * 一行，交给 stateOf 认 —— 和地址文字走同一套规矩，不另写一份。
 *
 * 和搜索一样：免费公共服务，失败一律静默，返回 null。
 * ------------------------------------------------------------------ */

/** 反查回来的东西 → 一行可以交给 stateOf 的文字。纯函数，好测 */
export function reverseText(json: unknown): string {
  const f = (json as { features?: { properties?: Record<string, unknown> }[] })?.features?.[0]
  const p = f?.properties ?? {}
  return [p.postcode, p.city, p.district, p.county, p.state]
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean)
    .join(', ')
}

export async function reverseState(
  at: { lat: number; lng: number },
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const url = new URL('https://photon.komoot.io/reverse')
    url.searchParams.set('lat', String(at.lat))
    url.searchParams.set('lon', String(at.lng))
    url.searchParams.set('limit', '1')
    const res = await fetch(url, { signal })
    if (!res.ok) return null
    const { stateOf } = await import('./region')
    return stateOf(reverseText(await res.json()))
  } catch {
    return null
  }
}
