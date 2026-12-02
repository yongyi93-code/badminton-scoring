import { useMemo, useRef, useState } from 'react'
import { lang, useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { playerMap, useApp } from '@/store/useApp'
import { Body, Button, EmptyState, Screen, Toast, TopBar } from '@/components/ui'
import { clubMonths, monthlyAwards } from '@/lib/awards'
import { defaultMonth, type MonthKey } from '@/lib/recap'
import { shareNodeAsImage } from '@/lib/shareImage'

/* ------------------------------------------------------------------ *
 * 月度颁奖典礼：全群一张颁奖名单，发到群里。
 *
 * 和月度回顾一样，屏幕上那张卡就是分享出去的那张图。
 * ------------------------------------------------------------------ */

const monthLabel = ({ year, month }: MonthKey, zh: boolean) =>
  zh
    ? `${year}年${month + 1}月`
    : new Date(year, month, 1).toLocaleString('en', { month: 'long', year: 'numeric' })

export function Awards() {
  const t = useT()
  const zh = lang() === 'zh'
  const back = useNav((s) => s.back)
  const { players, matches, predictions, clubs, clubId } = useApp()
  const names = useMemo(() => playerMap(players), [players])
  const club = clubs.find((c) => c.id === clubId)
  const nameOf = (id: string) => names.get(id)?.name ?? '?'

  const months = useMemo(() => clubMonths(matches), [matches])
  const [month, setMonth] = useState<MonthKey>(() => {
    const d = defaultMonth()
    return months.find((m) => m.year === d.year && m.month === d.month) ?? months[0] ?? d
  })
  const idx = months.findIndex((m) => m.year === month.year && m.month === month.month)
  const awards = useMemo(
    () => monthlyAwards(month, matches, predictions),
    [month, matches, predictions],
  )

  const cardRef = useRef<HTMLDivElement>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)

  async function share() {
    if (!cardRef.current) return
    setSharing(true)
    try {
      const outcome = await shareNodeAsImage(
        cardRef.current,
        `awards-${month.year}-${month.month + 1}.png`,
        t(`${monthLabel(month, true)}颁奖典礼`, `Awards — ${monthLabel(month, false)}`),
      )
      setToast(
        outcome === 'shared'
          ? t('已打开分享面板', 'Share sheet opened')
          : outcome === 'downloaded'
            ? t('图片已下载，可以发到群里', 'Image saved — send it to the group')
            : outcome === 'maybe-blocked'
              ? t(
                  '可能没存上 —— 从 WhatsApp、FB 里打开的页面，下载常常被吞掉。用手机自己的浏览器打开再试。',
                  'It may not have saved — pages opened inside WhatsApp or Facebook often swallow downloads. Try your phone’s own browser.',
                )
              : t('生成图片失败', 'Could not make the image'),
      )
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('生成图片失败', 'Could not make the image'))
    } finally {
      setSharing(false)
    }
  }

  return (
    <Screen>
      <TopBar
        title={t('月度颁奖典礼', 'Monthly awards')}
        onBack={back}
        right={
          <Button size="sm" onClick={share} disabled={sharing || awards.length === 0}>
            {sharing ? t('出图中…', 'Working…') : t('分享', 'Share')}
          </Button>
        }
      />
      <Body>
        {months.length === 0 ? (
          <EmptyState
            icon="🎖️"
            title={t('还没有可以颁的奖', 'No awards yet')}
            hint={t('群里打过球之后，每个月这里会有一份颁奖名单。', 'Once the club has played, each month gets its own awards here.')}
          />
        ) : (
          <>
            <div className="flex items-center justify-between">
              <button
                onClick={() => idx < months.length - 1 && setMonth(months[idx + 1])}
                disabled={idx < 0 || idx >= months.length - 1}
                className="text-brand-600 px-2 py-1 text-label font-semibold disabled:opacity-30"
              >
                ‹ {t('上个月', 'Earlier')}
              </button>
              <span className="text-ink-700 text-label font-semibold">{monthLabel(month, zh)}</span>
              <button
                onClick={() => idx > 0 && setMonth(months[idx - 1])}
                disabled={idx <= 0}
                className="text-brand-600 px-2 py-1 text-label font-semibold disabled:opacity-30"
              >
                {t('下个月', 'Later')} ›
              </button>
            </div>

            {awards.length === 0 ? (
              <EmptyState icon="🏸" title={t('这个月没打球', 'No matches this month')} />
            ) : (
              /* 分享出去的就是这一块。不做圆角：出图时四角会漏底色 */
              <div ref={cardRef} className="bg-brand-solid text-on-brand p-5">
                <p className="text-caption opacity-80">{club?.name ?? 'RALLY'}</p>
                <p className="mt-0.5 text-h2 font-bold">
                  {t(`🏆 ${monthLabel(month, true)}颁奖典礼`, `🏆 ${monthLabel(month, false)} awards`)}
                </p>

                <div className="mt-4 space-y-3">
                  {awards.map((a) => (
                    <div key={a.id} className="flex items-start gap-3 rounded-xl bg-white/10 px-3 py-2.5">
                      <span className="text-2xl leading-7">{a.emoji}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-caption opacity-75">{t(...a.title)}</p>
                        <p className="text-[17px] font-bold leading-snug">
                          {a.winners.map((w) => w.map(nameOf).join(' & ')).join(t('、', ', '))}
                        </p>
                        <p className="text-caption opacity-80">{t(...a.value)}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <p className="mt-5 text-right text-caption opacity-60">RALLY</p>
              </div>
            )}

            <p className="text-ink-500 text-caption">
              {t(
                '按这个月打完的比赛算（作废的和友谊赛不算）。并列的一起上台；同分超过三个人的奖项这个月不颁。胜率王要打满 5 场。',
                'Counts matches finished this month (void and club-friendly matches excluded). Ties share the award; if more than three tie, it isn’t given. Sharpshooter needs 5 matches.',
              )}
            </p>
          </>
        )}
      </Body>
      <Toast message={toast} onClose={() => setToast(null)} />
    </Screen>
  )
}
