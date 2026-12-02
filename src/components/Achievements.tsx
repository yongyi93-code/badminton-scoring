import { useState } from 'react'
import { useT } from '@/lib/i18n'
import { Sheet, cx } from '@/components/ui'
import { formatDateFull, toISODate } from '@/lib/format'
import type { Achievement } from '@/lib/achievements'

/* ------------------------------------------------------------------ *
 * 徽章墙
 *
 * 没拿到的也摆出来（灰的），而且写着差多少 —— 看得见下一个目标，
 * 才会想再打一场。只摆拿到的那几个，人不知道还有什么可追。
 *
 * 拿到的排前面：别人点进你的主页，先看到的是你有什么。
 * ------------------------------------------------------------------ */

export function AchievementWall({ list }: { list: Achievement[] }) {
  const t = useT()
  const [open, setOpen] = useState<Achievement | null>(null)
  const sorted = [...list].sort((a, b) => Number(!!b.at) - Number(!!a.at))

  return (
    <>
      <div className="grid grid-cols-4 gap-2">
        {sorted.map((a) => (
          <button
            key={a.id}
            onClick={() => setOpen(a)}
            className={cx(
              'border-line rounded-xl border px-1 py-2.5 text-center active:scale-95',
              a.at ? 'bg-surface' : 'bg-fill',
            )}
          >
            <span className={cx('block text-2xl leading-none', !a.at && 'opacity-30 grayscale')}>
              {a.emoji}
            </span>
            <span
              className={cx(
                'mt-1.5 block truncate text-[11px] leading-tight',
                a.at ? 'text-ink-900 font-semibold' : 'text-ink-500',
              )}
            >
              {t(...a.title)}
            </span>
            {!a.at && a.progress && (
              <span className="bg-line mx-2 mt-1.5 block h-1 overflow-hidden rounded-full">
                <span
                  className="bg-brand-600 block h-full rounded-full"
                  style={{ width: `${(a.progress.now / a.progress.goal) * 100}%` }}
                />
              </span>
            )}
          </button>
        ))}
      </div>

      <Sheet open={!!open} onClose={() => setOpen(null)} title={open ? t(...open.title) : ''}>
        {open && (
          <div className="space-y-2 pb-2 text-center">
            <p className={cx('text-6xl', !open.at && 'opacity-30 grayscale')}>{open.emoji}</p>
            <p className="text-ink-700 text-[15px]">{t(...open.how)}</p>
            {open.at ? (
              <p className="text-brand-700 text-caption font-semibold">
                {t(`${formatDateFull(toISODate(new Date(open.at)))} 拿到`, `Earned ${formatDateFull(toISODate(new Date(open.at)))}`)}
              </p>
            ) : open.progress ? (
              <p className="text-ink-500 text-caption">
                {t(
                  `进度 ${open.progress.now} / ${open.progress.goal}`,
                  `Progress ${open.progress.now} / ${open.progress.goal}`,
                )}
              </p>
            ) : (
              <p className="text-ink-500 text-caption">{t('还没拿到', 'Not yet')}</p>
            )}
          </div>
        )}
      </Sheet>
    </>
  )
}
