import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { Body, Button, Field, Screen, TopBar, cx, inputClass } from '@/components/ui'
import {
  ACCESS_LABELS,
  FACILITIES,
  FLOOR_LABELS,
  MAX_PHOTOS,
  courtPhotoUrl,
  courtsNear,
  nearbyDuplicate,
  removeCourtPhotos,
  submitCourt,
  uploadCourtPhoto,
  type Access,
  type Court,
  type Floor,
} from '@/lib/courts'
import { POOR_ACCURACY, locateBest } from '@/lib/locate'
import { rememberNear, reverseState } from '@/lib/geocode'
import { stateOf } from '@/lib/region'

/* ------------------------------------------------------------------ *
 * 交一个球场：人在球场里，打 GPS、拍照、填几样，交上去
 *
 * 一进来就开始定位 —— 人点「交球场」的意思就是「我在这儿」，
 * 再让他按一次是多余的。定到之后摆一张小地图，图钉不准可以拖。
 *
 * 照片一选就传（边传边显示），交的时候只是把路径写进去；
 * 中途不交就把已经传上去的删掉，不在桶里留垃圾。
 * ------------------------------------------------------------------ */

const PinPicker = lazy(() => import('@/components/PinPicker'))

export function CourtSubmit() {
  const t = useT()
  const back = useNav((s) => s.back)

  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [xy, setXy] = useState<{ lat: number; lng: number } | null>(null)
  const [accuracy, setAccuracy] = useState<number | null>(null)
  const [locating, setLocating] = useState(false)
  const [locError, setLocError] = useState<string | null>(null)
  const [photos, setPhotos] = useState<string[]>([])
  const [uploading, setUploading] = useState(0)
  const [count, setCount] = useState('')
  const [floor, setFloor] = useState<Floor | null>(null)
  const [access, setAccess] = useState<Access | null>(null)
  const [facilities, setFacilities] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [dupe, setDupe] = useState<Court | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const submitted = useRef(false)
  const photosRef = useRef<string[]>([])
  photosRef.current = photos
  const fileRef = useRef<HTMLInputElement>(null)

  const locate = () => {
    setLocating(true)
    setLocError(null)
    locateBest({
      onProgress: (f) => {
        setXy({ lat: f.lat, lng: f.lng })
        setAccuracy(f.accuracy)
      },
    })
      .then((f) => {
        setXy({ lat: f.lat, lng: f.lng })
        setAccuracy(f.accuracy)
        rememberNear({ lat: f.lat, lng: f.lng })
      })
      .catch((e) =>
        setLocError(
          e === 'denied'
            ? t('定位被拒了 —— 到手机设置里给浏览器开定位，再按一次。', 'Location was denied — allow it in your phone settings, then try again.')
            : t('一时定不到位。走到窗边或门口再试一次。', 'Could not get a fix. Try again near a window or the entrance.'),
        ),
      )
      .finally(() => setLocating(false))
  }

  /* 一进来就定位；离开时没交，就把传上去的照片删掉 */
  useEffect(() => {
    locate()
    return () => {
      if (!submitted.current) void removeCourtPhotos(photosRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 定到位之后：附近 100 米内是不是已经有人交过了 */
  useEffect(() => {
    if (!xy) return
    const timer = setTimeout(() => {
      void courtsNear(xy, 0.3).then((r) => setDupe(r.ok ? nearbyDuplicate(r.value, xy) : null))
    }, 800)
    return () => clearTimeout(timer)
  }, [xy])

  async function addPhotos(files: FileList | null) {
    if (!files) return
    const room = MAX_PHOTOS - photos.length
    const picked = [...files].slice(0, room)
    setUploading((n) => n + picked.length)
    for (const f of picked) {
      const r = await uploadCourtPhoto(f)
      setUploading((n) => n - 1)
      if (r.ok) setPhotos((p) => [...p, r.value])
      else setError(r.error)
    }
  }

  const ready = name.trim().length > 0 && !!xy && photos.length > 0 && uploading === 0 && !saving

  async function save() {
    if (!xy || !ready) return
    setSaving(true)
    setError(null)
    const state = stateOf(address) ?? (await reverseState(xy))
    const n = Number(count)
    const r = await submitCourt({
      name: name.trim(),
      address: address.trim() || null,
      state,
      lat: xy.lat,
      lng: xy.lng,
      court_count: Number.isInteger(n) && n > 0 ? n : null,
      floor,
      access,
      facilities,
      photos,
      note: note.trim() || null,
    })
    setSaving(false)
    if (!r.ok) {
      setError(r.error)
      return
    }
    submitted.current = true
    back()
  }

  const chip = (on: boolean) =>
    cx(
      'rounded-full border px-3 py-1.5 text-caption',
      on ? 'border-brand-600 bg-brand-100 text-brand-600 font-semibold' : 'border-line text-ink-700',
    )

  return (
    <Screen>
      <TopBar title={t('交一个球场', 'Add a court')} onBack={back} />
      <Body>
        <p className="text-ink-500 text-caption">
          {t(
            '人在球场里交最准：位置用手机 GPS，照片现场拍。交了马上公开，所有人都搜得到。',
            'Best done at the court: the spot comes from your GPS, the photos from your camera. It goes public straight away.',
          )}
        </p>

        <Field label={t('球场名字', 'Court name')}>
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder={t('例：Arena Badminton Bukit Jalil', 'e.g. Arena Badminton Bukit Jalil')}
          />
        </Field>

        {/* 位置 */}
        <div className="border-line rounded-xl border p-3.5">
          <p className="text-label font-semibold">{t('位置', 'Location')}</p>
          {xy ? (
            <>
              <p
                className={cx(
                  'mt-0.5 text-caption',
                  accuracy !== null && accuracy > POOR_ACCURACY ? 'text-warning-600' : 'text-ink-500',
                )}
              >
                {locating
                  ? t(`定位中，误差约 ${accuracy} 米，还在变准…`, `Locating — about ${accuracy} m, still improving…`)
                  : accuracy !== null
                    ? accuracy > POOR_ACCURACY
                      ? t(`误差约 ${accuracy} 米，有点大 —— 拖图钉放到球场上`, `About ${accuracy} m off — drag the pin onto the court`)
                      : t(`误差约 ${accuracy} 米。图钉不在球场上就拖一下`, `About ${accuracy} m. Drag the pin if it is off`)
                    : t('图钉不在球场上就拖一下，或者点地图', 'Drag the pin or tap the map if it is off')}
              </p>
              <div className="mt-2">
                <Suspense fallback={<div className="border-line bg-fill rounded-card h-[220px] animate-pulse border" />}>
                  <PinPicker value={xy} accuracy={accuracy} onChange={setXy} />
                </Suspense>
              </div>
              <Button size="sm" variant="soft" className="mt-2" disabled={locating} onClick={locate}>
                {locating ? t('定位中…', 'Locating…') : t('重新定位', 'Locate again')}
              </Button>
            </>
          ) : (
            <Button block variant="ghost" className="mt-2" disabled={locating} onClick={locate}>
              {locating ? t('定位中…', 'Locating…') : t('用我现在的位置', 'Use my location')}
            </Button>
          )}
          {locError && <p className="text-danger-600 mt-2 text-caption">{locError}</p>}
          {dupe && (
            <p className="text-warning-600 mt-2 text-caption">
              {t(
                `附近已经有人交过「${dupe.name}」了。如果是同一个球场，就不用再交了。`,
                `“${dupe.name}” is already listed right here. If it is the same court, no need to add it again.`,
              )}
            </p>
          )}
        </div>

        <Field label={t('地址（可留空）', 'Address (optional)')}>
          <input
            className={inputClass}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={200}
            placeholder={t('例：Jalan Jalil Perkasa 1, 57000 Kuala Lumpur', 'e.g. Jalan Jalil Perkasa 1, 57000 Kuala Lumpur')}
          />
        </Field>

        {/* 照片 */}
        <div className="border-line rounded-xl border p-3.5">
          <div className="flex items-baseline justify-between">
            <p className="text-label font-semibold">{t('球场照片', 'Court photos')}</p>
            <p className="text-ink-500 tnum text-caption">
              {photos.length}/{MAX_PHOTOS}
            </p>
          </div>
          <p className="text-ink-500 mt-0.5 text-caption">
            {t('拍 1 到 3 张，看得清场地就好。', 'One to three clear shots of the courts.')}
          </p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {photos.map((p) => (
              <div key={p} className="relative">
                <img src={courtPhotoUrl(p) ?? undefined} alt="" className="bg-fill aspect-square w-full rounded-xl object-cover" />
                <button
                  onClick={() => {
                    setPhotos((list) => list.filter((x) => x !== p))
                    void removeCourtPhotos([p])
                  }}
                  aria-label={t('去掉这张', 'Remove')}
                  className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/60 text-caption text-white"
                >
                  ✕
                </button>
              </div>
            ))}
            {Array.from({ length: uploading }, (_, i) => (
              <div key={`up${i}`} className="bg-fill aspect-square w-full animate-pulse rounded-xl" />
            ))}
            {photos.length + uploading < MAX_PHOTOS && (
              <button
                onClick={() => fileRef.current?.click()}
                className="border-line text-brand-600 flex aspect-square w-full flex-col items-center justify-center rounded-xl border border-dashed text-caption"
              >
                <span className="text-2xl">📷</span>
                {t('拍照 / 选图', 'Add photo')}
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addPhotos(e.target.files)
              e.target.value = ''
            }}
          />
        </div>

        <Field label={t('几片场（可留空）', 'How many courts (optional)')}>
          <input
            className={inputClass}
            value={count}
            inputMode="numeric"
            onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 2))}
            placeholder="8"
          />
        </Field>

        <div>
          <p className="text-label font-semibold">{t('地板', 'Floor')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(Object.keys(FLOOR_LABELS) as Floor[]).map((f) => (
              <button key={f} className={chip(floor === f)} onClick={() => setFloor(floor === f ? null : f)}>
                {t(...FLOOR_LABELS[f])}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-label font-semibold">{t('收费', 'Access')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(Object.keys(ACCESS_LABELS) as Access[]).map((a) => (
              <button key={a} className={chip(access === a)} onClick={() => setAccess(access === a ? null : a)}>
                {t(...ACCESS_LABELS[a])}
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-label font-semibold">{t('设施', 'Facilities')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {FACILITIES.map((f) => {
              const on = facilities.includes(f.id)
              return (
                <button
                  key={f.id}
                  className={chip(on)}
                  onClick={() => setFacilities((list) => (on ? list.filter((x) => x !== f.id) : [...list, f.id]))}
                >
                  {t(...f.label)}
                </button>
              )
            })}
          </div>
        </div>

        <Field label={t('备注（可留空）', 'Note (optional)')}>
          <input
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={200}
            placeholder={t('例：二楼，晚上 7 点后要预约', 'e.g. upstairs, book ahead after 7 pm')}
          />
        </Field>

        {error && <p className="text-danger-600 text-caption">{error}</p>}

        <Button block variant="primary" size="lg" disabled={!ready} onClick={save}>
          {saving ? t('交上去中…', 'Submitting…') : t('交上去', 'Submit court')}
        </Button>
        {!ready && !saving && (
          <p className="text-ink-500 text-caption">
            {t('要有名字、位置和至少一张照片才能交。', 'A name, a location and at least one photo are needed.')}
          </p>
        )}
      </Body>
    </Screen>
  )
}
