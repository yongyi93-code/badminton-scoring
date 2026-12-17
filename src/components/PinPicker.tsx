import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useTheme } from '@/store/useTheme'
import { pinIcon } from '@/components/VenueMap'

/* ------------------------------------------------------------------ *
 * 微调位置：一张小地图，图钉拖得动，点地图也能把图钉挪过去
 *
 * 不管坐标是哪来的 —— 手机定位、地址搜索、粘的坐标 —— 都可能差几十
 * 到几百米：室内定位飘、OpenStreetMap 上小球馆的位置本来就不准。
 * 人站在球馆门口，一眼就看得出图钉歪没歪，拖一下比任何算法都准。
 *
 * 淡蓝色的圈是这次定位的误差范围（只有手机定位时才有）：
 * 圈越大越不可信，正好提醒人「拖一下」。
 *
 * 和 VenueMap 一样按需加载（React.lazy），地图库不进主包。
 * ------------------------------------------------------------------ */

export default function PinPicker({
  value,
  accuracy,
  onChange,
  height = 220,
}: {
  value: { lat: number; lng: number }
  /** 定位误差（米）。有就画一个圈 */
  accuracy?: number | null
  onChange: (at: { lat: number; lng: number }) => void
  height?: number
}) {
  const { theme } = useTheme()
  const boxRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markerRef = useRef<L.Marker | null>(null)
  const circleRef = useRef<L.Circle | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  /* 建图，只建一次 */
  useEffect(() => {
    if (!boxRef.current || mapRef.current) return
    const map = L.map(boxRef.current, { zoomControl: false, attributionControl: true })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap',
    }).addTo(map)
    L.control.zoom({ position: 'bottomright' }).addTo(map)
    const marker = L.marker([value.lat, value.lng], { icon: pinIcon(true), draggable: true }).addTo(map)
    const round6 = (n: number) => Math.round(n * 1e6) / 1e6
    const emit = (ll: L.LatLng) => onChangeRef.current({ lat: round6(ll.lat), lng: round6(ll.lng) })
    marker.on('dragend', () => emit(marker.getLatLng()))
    map.on('click', (e: L.LeafletMouseEvent) => {
      marker.setLatLng(e.latlng)
      emit(e.latlng)
    })
    map.setView([value.lat, value.lng], 18)
    mapRef.current = map
    markerRef.current = marker
    return () => {
      map.remove()
      mapRef.current = null
      markerRef.current = null
      circleRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 外面换了坐标（重新定位、选了另一条搜索结果）：图钉和视野跟过去 */
  useEffect(() => {
    const map = mapRef.current
    const marker = markerRef.current
    if (!map || !marker) return
    const cur = marker.getLatLng()
    if (cur.lat !== value.lat || cur.lng !== value.lng) {
      marker.setLatLng([value.lat, value.lng])
      map.setView([value.lat, value.lng], Math.max(map.getZoom(), 17))
    }
  }, [value.lat, value.lng])

  /* 误差圈 */
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    circleRef.current?.remove()
    circleRef.current = null
    if (accuracy && accuracy > 0) {
      circleRef.current = L.circle([value.lat, value.lng], {
        radius: accuracy,
        color: '#2563eb',
        weight: 1,
        fillColor: '#2563eb',
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(map)
    }
    // 圈跟着「定位那一刻」的点，拖图钉时不跟着走 —— 它说的是那次定位有多不准
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accuracy])

  return (
    /* isolate：Leaflet 的层级关在框里，不压弹层（见 VenueMap 那条） */
    <div className="border-line rounded-card relative isolate overflow-hidden border">
      <div
        ref={boxRef}
        style={{ height }}
        className={
          theme === 'dark'
            ? '[&_.leaflet-tile-pane]:invert [&_.leaflet-tile-pane]:hue-rotate-180 [&_.leaflet-tile-pane]:brightness-95 [&_.leaflet-tile-pane]:contrast-90'
            : ''
        }
      />
    </div>
  )
}
