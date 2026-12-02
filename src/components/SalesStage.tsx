import type { ReactNode } from 'react'
import { cx } from '@/components/ui'
import { useT } from '@/lib/i18n'
import type { SeatItem } from '@/lib/sales'

/* ------------------------------------------------------------------ *
 * 销售室的「舞台」。
 *
 * 现在是 6 个座位格子加名字的占位；3D 办公室场景（Task 7）会换掉
 * 这个文件的内容，props 保持 { seats, scene } 不变，SalesRoom 不用动。
 * scene 是服务端的 office.scene_state（现在占位不用）。
 * ------------------------------------------------------------------ */

export type SalesStageProps = {
  seats: SeatItem[]
  scene: object | null
  /** 占位专用：第一个空座位上摆「去销售部」按钮 */
  seatAction?: (seat: SeatItem) => ReactNode
}

export function SalesStage({ seats, seatAction }: SalesStageProps) {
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
