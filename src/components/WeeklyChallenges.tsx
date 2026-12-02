import { useMemo } from 'react'
import { useT } from '@/lib/i18n'
import { useApp } from '@/store/useApp'
import { CHALLENGE_COINS, weekChallenges, weekStart } from '@/lib/challenges'
import { coinCountable } from '@/lib/avatar'
import { cx } from '@/components/ui'

/* ------------------------------------------------------------------ *
 * 本周挑战卡。「我的」页上，战绩卡下面。
 *
 * 进度写成「2/3」而不只是一个勾：差一场的时候人最想再打一场。
 * ------------------------------------------------------------------ */

const DAY = 24 * 60 * 60 * 1000

export function WeeklyChallenges({ playerId }: { playerId: string }) {
  const t = useT()
  const matches = useApp((s) => s.matches)
  const now = Date.now()
  const list = useMemo(
    () => weekChallenges(playerId, matches, now, coinCountable),
    // 按周缓存就够了：同一周里只有比赛变了才需要重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [playerId, matches, weekStart(now)],
  )
  const done = list.filter((c) => c.done).length
  const daysLeft = Math.max(1, Math.ceil((weekStart(now) + 7 * DAY - now) / DAY))

  return (
    <div className="border-line bg-surface rounded-card border p-4">
      <div className="flex items-baseline justify-between">
        <p className="text-title">{t('本周挑战', 'This week')}</p>
        <p className="text-ink-500 text-caption">
          {t(`${done}/3 完成 · 还剩 ${daysLeft} 天`, `${done}/3 done · ${daysLeft}d left`)}
        </p>
      </div>
      <div className="mt-3 space-y-2.5">
        {list.map((c) => (
          <div key={c.id} className="flex items-center gap-3">
            <span
              className={cx(
                'flex size-6 shrink-0 items-center justify-center rounded-full text-caption',
                c.done ? 'bg-brand-solid text-on-brand' : 'border-line border',
              )}
            >
              {c.done ? '✓' : ''}
            </span>
            <div className="min-w-0 flex-1">
              <p className={cx('text-[15px]', c.done ? 'text-ink-500 line-through' : 'text-ink-900')}>
                {t(...c.title)}
              </p>
              {!c.done && c.goal > 1 && (
                <div className="bg-line mt-1 h-1 overflow-hidden rounded-full">
                  <div
                    className="bg-brand-600 h-full rounded-full"
                    style={{ width: `${(c.now / c.goal) * 100}%` }}
                  />
                </div>
              )}
            </div>
            <span className="text-ink-500 tnum shrink-0 text-caption">
              {c.done ? `+${CHALLENGE_COINS}` : `${c.now}/${c.goal}`}
            </span>
          </div>
        ))}
      </div>
      <p className="text-ink-500 mt-3 text-caption">
        {t(
          `每完成一个送 ${CHALLENGE_COINS} 金币。每周一换一组，大家这周的挑战都一样。`,
          `Each one done is worth ${CHALLENGE_COINS} coins. New set every Monday — same for everyone.`,
        )}
      </p>
    </div>
  )
}
