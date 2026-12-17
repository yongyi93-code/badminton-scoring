import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { useAuth } from '@/store/useAuth'
import { Body, Button, EmptyState, Screen, Sheet, Toast, TopBar, cx } from '@/components/ui'
import type { MapPin } from '@/components/VenueMap'
import {
  ACCESS_LABELS,
  FACILITIES,
  FLOOR_LABELS,
  RADII,
  courtPhotoUrl,
  courtsNear,
  deleteCourt,
  type WithDistance,
} from '@/lib/courts'
import { FALLBACK_NEAR, lastNear, rememberNear } from '@/lib/geocode'
import { locateBest } from '@/lib/locate'
import { stateName } from '@/lib/region'
import { lang } from '@/lib/i18n'
import { socialState } from '@/store/useSocial'

/* ------------------------------------------------------------------ *
 * 附近羽球场
 *
 * 大家一起交的公开球场目录（lib/courts.ts）。搜的是「以某个点为中心、
 * 几公里以内」：一进来先用这台手机上次知道的位置（不弹定位权限框，
 * 一进页面就弹，十个人有九个会拒），按「用我现在的位置」才真的定位。
 * ------------------------------------------------------------------ */

const VenueMap = lazy(() =>
  import('@/components/VenueMap').then((m) => ({ default: m.VenueMap })),
)

const fmtKm = (km: number) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`)

export function Courts() {
  const t = useT()
  const zh = lang() === 'zh'
  const back = useNav((s) => s.back)
  const push = useNav((s) => s.push)
  const session = useAuth().session

  const [center, setCenter] = useState(() => lastNear() ?? FALLBACK_NEAR)
  const [usingMe, setUsingMe] = useState(false)
  const [km, setKm] = useState<number>(5)
  const [list, setList] = useState<WithDistance[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [locating, setLocating] = useState(false)
  const [open, setOpen] = useState<WithDistance | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!session) return
    setError(null)
    const r = await courtsNear(center, km)
    if (r.ok) setList(r.value)
    else setError(r.error)
  }, [center, km, session])

  useEffect(() => {
    void load()
  }, [load])

  const locate = () => {
    setLocating(true)
    locateBest({ goodEnough: 50, maxWait: 8000 })
      .then((f) => {
        const at = { lat: f.lat, lng: f.lng }
        rememberNear(at)
        setCenter(at)
        setUsingMe(true)
      })
      .catch((e) =>
        setToast(
          e === 'denied'
            ? t('定位被拒了，到手机设置里给浏览器开定位', 'Location was denied — allow it in your phone settings')
            : t('一时定不到位，等一下再试', 'Could not get your location — try again'),
        ),
      )
      .finally(() => setLocating(false))
  }

  const pins = useMemo<MapPin[]>(
    () => (list ?? []).map((c) => ({ key: c.id, label: c.name, lat: c.lat, lng: c.lng, address: c.address ?? undefined })),
    [list],
  )

  const uid = session?.user.id ?? null
  const canDelete = (c: WithDistance) => !!uid && (c.created_by === uid || socialState().isAdmin)

  if (!session) {
    return (
      <Screen>
        <TopBar title={t('附近羽球场', 'Courts near me')} onBack={back} />
        <Body>
          <EmptyState
            icon="📍"
            title={t('先登录才看得到球场', 'Sign in to see courts')}
            hint={t('球场目录是大家一起维护的，登录之后就能搜、也能交。', 'The court directory is shared by everyone — sign in to search and add courts.')}
          />
        </Body>
      </Screen>
    )
  }

  return (
    <Screen>
      <TopBar
        title={t('附近羽球场', 'Courts near me')}
        onBack={back}
        right={
          <Button size="sm" variant="primary" onClick={() => push({ name: 'courtSubmit' })}>
            {t('＋ 交球场', '+ Add')}
          </Button>
        }
      />
      <Body>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="soft" disabled={locating} onClick={locate}>
            {locating ? t('定位中…', 'Locating…') : t('📍 用我现在的位置', '📍 Use my location')}
          </Button>
          <span className="text-ink-500 min-w-0 truncate text-caption">
            {usingMe
              ? t('以你现在的位置为中心', 'Centred on where you are')
              : lastNear()
                ? t('以你上次的位置为中心', 'Centred on your last known spot')
                : t('以吉隆坡为中心', 'Centred on Kuala Lumpur')}
          </span>
        </div>

        <div className="flex gap-1.5">
          {RADII.map((r) => (
            <button
              key={r}
              onClick={() => setKm(r)}
              className={cx(
                'flex-1 rounded-full border py-1.5 text-label',
                km === r ? 'border-brand-600 bg-brand-100 text-brand-600 font-semibold' : 'border-line text-ink-700',
              )}
            >
              {r} km
            </button>
          ))}
        </div>

        {pins.length > 0 && (
          <Suspense fallback={<div className="border-line bg-fill rounded-card h-[260px] animate-pulse border" />}>
            <VenueMap
              pins={pins}
              height={260}
              onPick={(pin) => setOpen(list?.find((c) => c.id === pin.key) ?? null)}
            />
          </Suspense>
        )}

        {error ? (
          <p className="text-danger-600 text-caption">{error}</p>
        ) : list === null ? (
          <p className="text-ink-500 text-caption">{t('搜索中…', 'Searching…')}</p>
        ) : list.length === 0 ? (
          <EmptyState
            icon="🏸"
            title={t(`${km} 公里内还没有人交过球场`, `No courts within ${km} km yet`)}
            hint={t(
              '你在球场里的话，拍几张照、交一个 —— 下一个找球场的人就看得到了。也可以把范围放大一点。',
              'If you are at a court, snap a few photos and add it — the next person looking will find it. Or widen the range.',
            )}
            action={
              <Button variant="primary" onClick={() => push({ name: 'courtSubmit' })}>
                {t('交一个球场', 'Add a court')}
              </Button>
            }
          />
        ) : (
          <div className="space-y-2">
            {list.map((c) => (
              <button
                key={c.id}
                onClick={() => setOpen(c)}
                className="border-line bg-surface active:bg-fill rounded-card flex w-full gap-3 border p-2.5 text-left"
              >
                {c.photos[0] ? (
                  <img
                    src={courtPhotoUrl(c.photos[0]) ?? undefined}
                    alt=""
                    loading="lazy"
                    className="bg-fill size-16 shrink-0 rounded-xl object-cover"
                  />
                ) : (
                  <span className="bg-fill flex size-16 shrink-0 items-center justify-center rounded-xl text-2xl">🏸</span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-ink-900 truncate font-semibold">{c.name}</span>
                    <span className="text-brand-600 tnum shrink-0 text-caption font-semibold">{fmtKm(c.km)}</span>
                  </span>
                  <span className="text-ink-500 block truncate text-caption">
                    {[c.address, stateName(c.state, zh)].filter(Boolean).join(' · ') || t('没填地址', 'No address')}
                  </span>
                  <span className="text-ink-700 mt-0.5 block truncate text-caption">
                    {[
                      c.court_count ? t(`${c.court_count} 片场`, `${c.court_count} courts`) : null,
                      c.floor ? t(...FLOOR_LABELS[c.floor]) : null,
                      c.access ? t(...ACCESS_LABELS[c.access]) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </Body>

      <Sheet open={!!open} onClose={() => setOpen(null)} title={open?.name ?? ''}>
        {open && (
          <div className="space-y-3">
            {open.photos.length > 0 && (
              <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1">
                {open.photos.map((p) => (
                  <img
                    key={p}
                    src={courtPhotoUrl(p) ?? undefined}
                    alt=""
                    className="bg-fill h-44 w-[80%] shrink-0 snap-center rounded-xl object-cover"
                  />
                ))}
              </div>
            )}
            <p className="text-ink-700 text-[15px]">
              {[open.address, stateName(open.state, zh)].filter(Boolean).join(' · ') || t('没填地址', 'No address')}
              <span className="text-brand-600 ml-2 font-semibold">{fmtKm(open.km)}</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {[
                open.court_count ? t(`${open.court_count} 片场`, `${open.court_count} courts`) : null,
                open.floor ? t(...FLOOR_LABELS[open.floor]) : null,
                open.access ? t(...ACCESS_LABELS[open.access]) : null,
                ...FACILITIES.filter((f) => open.facilities.includes(f.id)).map((f) => t(...f.label)),
              ]
                .filter(Boolean)
                .map((x) => (
                  <span key={x} className="border-line text-ink-700 rounded-full border px-3 py-1 text-caption">
                    {x}
                  </span>
                ))}
            </div>
            {open.note && <p className="text-ink-700 text-[15px]">{open.note}</p>}
            <Button
              block
              variant="primary"
              size="lg"
              onClick={() =>
                window.open(
                  `https://www.google.com/maps/dir/?api=1&destination=${open.lat},${open.lng}`,
                  '_blank',
                  'noopener',
                )
              }
            >
              {t('带我去', 'Take me there')}
            </Button>
            {canDelete(open) && (
              <Button
                block
                variant="danger"
                onClick={async () => {
                  const r = await deleteCourt(open)
                  if (r.ok) {
                    setList((l) => l?.filter((c) => c.id !== open.id) ?? null)
                    setOpen(null)
                    setToast(t('删掉了', 'Deleted'))
                  } else setToast(r.error)
                }}
              >
                {t('删掉这个球场', 'Delete this court')}
              </Button>
            )}
          </div>
        )}
      </Sheet>
      <Toast message={toast} onClose={() => setToast(null)} />
    </Screen>
  )
}
