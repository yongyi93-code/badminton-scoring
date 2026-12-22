import { useMemo, useRef, useState } from 'react'
import { lang, useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { playerMap, useApp } from '@/store/useApp'
import { Body, Button, EmptyState, Screen, Toast, TopBar, cx } from '@/components/ui'
import { activeMonths, defaultMonth, recapOf, type MonthKey } from '@/lib/recap'
import { percent, signed } from '@/lib/format'
import { shareNodeAsImage } from '@/lib/shareImage'

/* ------------------------------------------------------------------ *
 * 月度回顾
 *
 * 一张能发进群里的卡：这个月打了几场、跟谁最合、输给谁最多、
 * 最大的一次翻盘。卡就是要被分享的那张图 —— 屏幕上看到的和发出去的
 * 是同一个节点，免得「看着好好的，发出去少一块」。
 * ------------------------------------------------------------------ */

const monthLabel = ({ year, month }: MonthKey, zh: boolean) =>
  zh
    ? `${year}年${month + 1}月`
    : new Date(year, month, 1).toLocaleString('en', { month: 'long', year: 'numeric' })

export function Recap({ playerId }: { playerId: string }) {
  const t = useT()
  const zh = lang() === 'zh'
  const back = useNav((s) => s.back)
  const { players, matches, sessions } = useApp()
  const names = useMemo(() => playerMap(players), [players])
  const me = names.get(playerId)
  const nameOf = (id: string) => names.get(id)?.name ?? '?'

  const months = useMemo(() => activeMonths(playerId, matches), [playerId, matches])
  const [month, setMonth] = useState<MonthKey>(() => {
    const d = defaultMonth()
    /* 默认那个月一场没打的话，跳到最近打过的那个月 */
    return months.find((m) => m.year === d.year && m.month === d.month) ?? months[0] ?? d
  })
  const idx = months.findIndex((m) => m.year === month.year && m.month === month.month)
  const recap = useMemo(
    () => recapOf(playerId, month, matches, sessions),
    [playerId, month, matches, sessions],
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
        `recap-${month.year}-${month.month + 1}.png`,
        t(`${me?.name ?? ''} 的${monthLabel(month, true)}回顾`, `${me?.name ?? ''} — ${monthLabel(month, false)}`),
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

  if (!me || months.length === 0) {
    return (
      <Screen>
        <TopBar title={t('月度回顾', 'Monthly recap')} onBack={back} />
        <Body>
          <EmptyState
            icon="📅"
            title={t('还没有可以回顾的', 'Nothing to look back on yet')}
            hint={t('打完几场之后，每个月这里会有一张总结卡。', 'Play a few matches and a summary card shows up here each month.')}
          />
        </Body>
      </Screen>
    )
  }

  const highlights: { icon: string; label: string; value: string }[] = []
  if (recap.partner)
    highlights.push({
      icon: '🤝',
      label: t('最佳拍档', 'Best partner'),
      value: t(
        `${nameOf(recap.partner.id)} · 一起赢 ${recap.partner.wins} 场`,
        `${nameOf(recap.partner.id)} · ${recap.partner.wins} wins together`,
      ),
    })
  if (recap.rival)
    highlights.push({
      icon: '😈',
      label: t('宿敌', 'Nemesis'),
      value: t(
        `${nameOf(recap.rival.id)} · 输他 ${recap.rival.losses} 场`,
        `${nameOf(recap.rival.id)} · lost to them ${recap.rival.losses}×`,
      ),
    })
  if (recap.venue)
    highlights.push({
      icon: '📍',
      label: t('最常去', 'Home court'),
      value: t(`${recap.venue.name} · ${recap.venue.games} 场`, `${recap.venue.name} · ${recap.venue.games} games`),
    })
  if (recap.comeback)
    highlights.push({
      icon: '🔄',
      label: t('最大翻盘', 'Biggest comeback'),
      value: t(
        `落后 ${recap.comeback.gap} 分，最后 ${recap.comeback.mine}:${recap.comeback.theirs} 赢`,
        `Down ${recap.comeback.gap}, won ${recap.comeback.mine}–${recap.comeback.theirs}`,
      ),
    })
  if (recap.streak >= 2)
    highlights.push({
      icon: '🔥',
      label: t('最长连胜', 'Best streak'),
      value: t(`${recap.streak} 场`, `${recap.streak} in a row`),
    })

  return (
    <Screen>
      <TopBar
        title={t('月度回顾', 'Monthly recap')}
        onBack={back}
        right={
          <Button size="sm" onClick={share} disabled={sharing || recap.games === 0}>
            {sharing ? t('出图中…', 'Working…') : t('分享', 'Share')}
          </Button>
        }
      />
      <Body>
        {/* 月份切换：只在打过球的月份之间跳 */}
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

        {recap.games === 0 ? (
          <EmptyState icon="🏸" title={t('这个月没打球', 'No matches this month')} />
        ) : (
          /* 这一块就是分享出去的图。不做圆角：出图时四角会漏底色 */
          <div ref={cardRef} className="bg-brand-solid text-on-brand p-5">
            <p className="text-caption opacity-80">{t('月度回顾', 'MONTHLY RECAP')}</p>
            <p className="mt-0.5 text-h2 font-bold">{me.name}</p>
            <p className="text-label opacity-80">{monthLabel(month, zh)}</p>

            <div className="mt-4 grid grid-cols-3 gap-2 border-y border-white/20 py-3.5 text-center">
              <div>
                <p className="tnum text-h2 font-bold">{recap.games}</p>
                <p className="text-caption opacity-75">{t('场', 'played')}</p>
              </div>
              <div>
                <p className="tnum text-h2 font-bold">{recap.wins}</p>
                <p className="text-caption opacity-75">{t('胜', 'won')}</p>
              </div>
              <div>
                <p className="tnum text-h2 font-bold">{percent(recap.winRate)}</p>
                <p className="text-caption opacity-75">{t('胜率', 'win rate')}</p>
              </div>
            </div>

            <div className="mt-3 flex justify-between text-label">
              <span className="opacity-80">
                {t(
                  `得 ${recap.pointsFor} · 失 ${recap.pointsAgainst}`,
                  `${recap.pointsFor} for · ${recap.pointsAgainst} against`,
                )}
              </span>
              <span className={cx('font-semibold')}>{t('积分', 'Points')} {signed(recap.mmrDelta)}</span>
            </div>

            {highlights.length > 0 && (
              <div className="mt-4 space-y-2.5">
                {highlights.map((h) => (
                  <div key={h.label} className="flex items-start gap-3">
                    <span className="text-xl leading-6">{h.icon}</span>
                    <div className="min-w-0">
                      <p className="text-caption opacity-70">{h.label}</p>
                      <p className="text-[15px] font-semibold">{h.value}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {recap.badges.length > 0 && (
              <div className="mt-4 rounded-xl bg-white/12 p-3">
                <p className="text-caption opacity-75">{t('本月新徽章', 'New badges')}</p>
                <p className="mt-1 text-[15px] font-semibold">
                  {recap.badges.map((b) => `${b.emoji} ${t(...b.title)}`).join('　')}
                </p>
              </div>
            )}

            <p className="mt-5 text-right text-caption opacity-60">RALLY</p>
          </div>
        )}
      </Body>
      <Toast message={toast} onClose={() => setToast(null)} />
    </Screen>
  )
}
