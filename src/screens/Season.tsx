import { useMemo } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { playerMap, useApp } from '@/store/useApp'
import { Body, Card, EmptyState, Screen, SectionTitle, TopBar, cx } from '@/components/ui'
import { percent } from '@/lib/format'
import {
  MEDAL,
  SEASON_MIN_GAMES,
  daysLeft,
  prevSeason,
  seasonName,
  seasonOf,
  seasonStandings,
  type Season as SeasonKey,
} from '@/lib/seasons'

/* ------------------------------------------------------------------ *
 * 赛季榜（全群，所有球馆合计）
 *
 * 原来赛季只藏在「某个球馆的排行榜 → 时间筛选 → 本赛季」里，
 * 而赛季称号算的是全群 —— 人找不到，找到了看的也不是同一张榜。
 * 这一屏就是称号按的那一张榜，从「排名」页顶上直接进。
 * ------------------------------------------------------------------ */

export function Season() {
  const t = useT()
  const back = useNav((s) => s.back)
  const push = useNav((s) => s.push)
  const { players, sessions, matches } = useApp()
  const names = useMemo(() => playerMap(players), [players])
  const ids = useMemo(() => players.map((p) => p.id), [players])
  const now = seasonOf(new Date())
  const standings = useMemo(
    () => seasonStandings(sessions, matches, ids, now),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessions, matches, ids, now.year, now.q],
  )

  /* 往届：最近四季的前三名 */
  const past = useMemo(() => {
    const out: { season: SeasonKey; top: string[] }[] = []
    let s = prevSeason(now)
    for (let i = 0; i < 4; i++, s = prevSeason(s)) {
      const top = seasonStandings(sessions, matches, ids, s).slice(0, 3).map((x) => x.playerId)
      if (top.length) out.push({ season: s, top })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, matches, ids, now.year, now.q])

  const nameOf = (id: string) => names.get(id)?.name ?? t('已删除', 'Deleted')

  return (
    <Screen>
      <TopBar
        title={t(`${seasonName(now)} 赛季`, `Season ${seasonName(now)}`)}
        subtitle={t(`还剩 ${daysLeft(now)} 天`, `${daysLeft(now)} days left`)}
        onBack={back}
      />
      <Body>
        <p className="text-ink-500 text-caption">
          {t(
            `全群所有球馆合计，按胜率排，同胜率看净分差。打满 ${SEASON_MIN_GAMES} 场才排名次。赛季结束时前三名拿永久称号，下一季所有人重新起跑；积分和段位不受影响。`,
            `All venues together, ranked by win rate then point difference. ${SEASON_MIN_GAMES} matches to qualify. The top three earn a permanent title when the season ends, then everyone restarts; points and tiers are untouched.`,
          )}
        </p>

        {standings.length === 0 ? (
          <EmptyState
            icon="🏆"
            title={t('这一季还没人上榜', 'Nobody qualified yet this season')}
            hint={t(`打满 ${SEASON_MIN_GAMES} 场就上榜。`, `Play ${SEASON_MIN_GAMES} matches to get on the board.`)}
          />
        ) : (
          <div className="border-line rounded-card divide-line divide-y overflow-hidden border">
            {standings.map((s, i) => (
              <button
                key={s.playerId}
                onClick={() => push({ name: 'profile', playerId: s.playerId })}
                className={cx(
                  'bg-surface active:bg-fill flex w-full items-center gap-3 px-4 py-3 text-left',
                  i < 3 && 'bg-warning-50',
                )}
              >
                <span className="tnum w-7 shrink-0 text-center text-title">
                  {i < 3 ? MEDAL[i] : i + 1}
                </span>
                <span className="text-ink-900 min-w-0 flex-1 truncate text-[15px] font-medium">
                  {nameOf(s.playerId)}
                </span>
                <span className="text-ink-500 tnum shrink-0 text-caption">
                  {t(`${s.wins}胜${s.losses}负`, `${s.wins}W ${s.losses}L`)}
                </span>
                <span className="tnum w-12 shrink-0 text-right font-semibold">{percent(s.winRate)}</span>
              </button>
            ))}
          </div>
        )}

        {past.length > 0 && (
          <>
            <SectionTitle>{t('往届前三', 'Past seasons')}</SectionTitle>
            <div className="space-y-2">
              {past.map((p) => (
                <Card key={seasonName(p.season)}>
                  <p className="text-ink-500 text-caption">{seasonName(p.season)}</p>
                  <p className="text-ink-900 mt-1 text-[15px]">
                    {p.top.map((id, i) => `${MEDAL[i]} ${nameOf(id)}`).join('　')}
                  </p>
                </Card>
              ))}
            </div>
          </>
        )}
      </Body>
    </Screen>
  )
}
