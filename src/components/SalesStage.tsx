import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '@/components/ui'
import { useT } from '@/lib/i18n'
import type { SeatItem } from '@/lib/sales'
import { humansOf, toOfficeState, webglOk } from '@/lib/officeScene'
import type { Office } from '@/office/mount'

/* ------------------------------------------------------------------ *
 * 销售室的「舞台」：组长办公室的 3D 场景（AI 员工 + 后排 6 个销售座位，
 * 坐着的人画成普通上班族，头上有名字）。
 *
 * 场景连同 three.js 是懒加载的（@/office/mount），主包不变大。
 * 下载中、或者这台机器画不了 WebGL，就是原来的 6 个座位格子。
 * scene 是服务端的 office.scene_state（{ agents: { id: 状态 } }），
 * 翻成场景 update() 要的样子再喂进去。
 *
 * legacyFull：组长设了「旧客户全开」才画完整装修的办公室，不然是基础办公室；
 * 变了就重新搭一次场景。
 *
 * 手机上：舞台固定高度；平时手指滑过去是滚页面，按「转动视角」才转镜头。
 * ------------------------------------------------------------------ */

export type SalesStageProps = {
  seats: SeatItem[]
  scene: object | null
  /** 完整装修（offices.legacy_full）；不给 = 基础办公室 */
  legacyFull?: boolean
  /** 座位上的动作（第一个空座位上摆「去销售部」按钮） */
  seatAction?: (seat: SeatItem) => ReactNode
}

type Mode = 'loading' | '3d' | 'tiles'

export function SalesStage({ seats, scene, legacyFull = false, seatAction }: SalesStageProps) {
  const t = useT()
  const [mode, setMode] = useState<Mode>(() => (webglOk() ? 'loading' : 'tiles'))
  const [interact, setInteract] = useState(false)
  /* 每搭好一次场景 +1：重新搭之后把人和状态再喂一遍 */
  const [built, setBuilt] = useState(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const labelsRef = useRef<HTMLDivElement>(null)
  const officeRef = useRef<Office | null>(null)
  const want3d = mode !== 'tiles'

  useEffect(() => {
    if (!want3d) return
    let gone = false
    import('@/office/mount')
      .then(({ mountOffice }) => {
        if (gone || !stageRef.current || !labelsRef.current) return
        officeRef.current = mountOffice(stageRef.current, labelsRef.current, { full: legacyFull })
        setMode('3d')
        setBuilt((n) => n + 1)
      })
      .catch(() => {
        if (!gone) setMode('tiles')
      })
    return () => {
      gone = true
      officeRef.current?.dispose()
      officeRef.current = null
    }
  }, [want3d, legacyFull])

  const someone = t('有人', 'Someone')
  useEffect(() => {
    const office = officeRef.current
    if (mode !== '3d' || !office) return
    office.update(toOfficeState(scene))
    office.setHumans(humansOf(seats, someone))
  }, [mode, scene, seats, someone, built])

  const done = () => {
    setInteract(false)
    officeRef.current?.focusRoom('workspace')
  }

  const tiles = <SeatTiles seats={seats} seatAction={seatAction} />
  if (mode === 'tiles') return tiles

  const taken = seats.filter((s) => s.name !== null)
  const actions = seats.flatMap((s) => {
    const node = seatAction?.(s)
    return node ? [<Fragment key={s.seat}>{node}</Fragment>] : []
  })
  return (
    <div className="space-y-2">
      <div className="office-stage relative h-[45vh] max-h-[440px] min-h-64 w-full overflow-hidden rounded-xl bg-[#cfe3f1]">
        <div
          ref={stageRef}
          className="absolute inset-0"
          style={{ pointerEvents: interact ? 'auto' : 'none' }}
          role="img"
          aria-label={t(
            `销售部：${taken.length}/6 个座位有人${taken.length ? '，' + taken.map((s) => `${s.seat} 号 ${s.name || someone}`).join('、') : ''}`,
            `Sales room: ${taken.length}/6 seats taken${taken.length ? ' — ' + taken.map((s) => `${s.seat}: ${s.name || someone}`).join(', ') : ''}`,
          )}
        />
        <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
        {mode === 'loading' && <div className="bg-surface absolute inset-0 overflow-auto p-1">{tiles}</div>}
        {mode === '3d' && (
          <button
            data-stage-toggle
            onClick={interact ? done : () => setInteract(true)}
            className={cx(
              'text-caption absolute right-2 bottom-2 rounded-full px-3 py-1.5 font-medium shadow',
              interact ? 'bg-brand-solid text-on-brand' : 'text-ink-900 bg-white/90',
            )}
          >
            {interact ? t('完成', 'Done') : t('👆 转动视角', '👆 Look around')}
          </button>
        )}
      </div>
      {mode === '3d' && actions.length > 0 && <div className="flex justify-center">{actions}</div>}
    </div>
  )
}

/** 6 个座位格子：下载场景的时候、或者画不了 3D 的时候用 */
function SeatTiles({ seats, seatAction }: Pick<SalesStageProps, 'seats' | 'seatAction'>) {
  const t = useT()
  return (
    <div className="grid grid-cols-3 gap-2" role="list" aria-label={t('6 个座位', '6 seats')}>
      {seats.map((s) => (
        <div
          key={s.seat}
          role="listitem"
          className={cx(
            'border-line flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center',
            s.name !== null ? 'bg-brand-50' : 'bg-fill',
            s.me && 'border-brand-600',
          )}
        >
          <span className="text-ink-500 text-caption">{s.seat}</span>
          {s.name !== null ? (
            <span className="max-w-full truncate text-sm font-medium">
              {s.name || t('有人', 'Someone')}
              {s.me && t('（我）', ' (me)')}
            </span>
          ) : (
            (seatAction?.(s) ?? <span className="text-ink-300 text-sm">{t('空', 'Free')}</span>)
          )}
        </div>
      ))}
    </div>
  )
}
