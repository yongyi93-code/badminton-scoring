import { pick, useT } from '@/lib/i18n'
import { useMemo, useState } from 'react'
import { playerMap, sessionMatches, useApp } from '@/store/useApp'
import { useNav } from '@/store/useNav'
import { SEASON_MIN_GAMES, daysLeft, seasonName, seasonOf } from '@/lib/seasons'
import {
  Body,
  Card,
  EmptyState,
  Pill,
  Screen,
  Sheet,
  TopBar,
  cx,
} from '@/components/ui'
import { Avatar } from '@/components/PlayerBits'
import { RankTable } from '@/components/RankTable'
import { Podium } from '@/components/Podium'
import {
  computeStats,
  matchesInPeriod,
  PERIOD_LABELS,
  rankPlayers,
  type Period,
} from '@/lib/ranking'
import {
  matchesAtVenue,
  playerIdsAtVenue,
  venueLabel,
  venueSummaries,
} from '@/lib/venues'
import { formatDate, percent, signed } from '@/lib/format'
import {
  LOSS_POINTS,
  progressByPlayer,
  UPSET_MULTIPLIER,
  WIN_POINTS,
} from '@/lib/avatar'
import { RANK_MIN_GAMES } from '@/types'

/*
 * 排行榜一定是「某个范围的」排行榜，没有全员榜。
 *
 * 原来还有一个「所有球馆累计」的模式，连着球员库一起去掉了：
 * 这个 App 不再有「翻一遍所有人」这件事 —— 你只在自己打过的球局和
 * 常去的球馆里看见别人。范围由调用方给死，屏内不能切。
 */
type Scope = { sessionId: string; venue?: undefined } | { venue: string; sessionId?: undefined }

/**
 * 排序口径。
 *
 * 规格 §G 写的是「默认按 MMR」，这里默认仍然是胜率 —— 因为
 * 「场馆之王」「今晚 MVP」和首页快讯全都走同一个 rankPlayers，
 * 只改这一屏的默认值，App 里就会同时存在两个「第一名」。
 * MMR 作为可选口径给出来，真要整体改口径是另一件事，得一起改。
 */
type SortBy = 'winRate' | 'mmr' | 'games'

const SORT_LABELS: Record<SortBy, [string, string]> = {
  winRate: ['胜率', 'Win rate'],
  mmr: ['积分', 'Points'],
  games: ['场次', 'Matches'],
}

export function Leaderboard({ sessionId, venue }: Scope) {
  const t = useT()
  const { players, sessions, matches, avatars, meId } = useApp()
  const back = useNav((s) => s.back)
  const push = useNav((s) => s.push)
  const [period, setPeriod] = useState<Period>('all')
  const [sortBy, setSortBy] = useState<SortBy>('winRate')
  const [picker, setPicker] = useState<'period' | 'sort' | null>(null)

  const session = sessions.find((s) => s.id === sessionId)
  const names = useMemo(() => playerMap(players), [players])
  const venues = useMemo(
    () => venueSummaries(sessions, matches),
    [sessions, matches],
  )

  /**
   * 段位一律按「所有比赛」算，不跟着场馆和周期筛选走。
   * 段位是这个人的整体水平，换个范围看名次会变、但段位不该变，
   * 否则同一个人在两个榜上显示两个段位，谁也说不清哪个才算数。
   */
  const progressById = useMemo(() => progressByPlayer(matches), [matches])

  const ranked = useMemo(() => {
    const base = (() => {
      if (session) {
        const ms = sessionMatches(matches, session.id)
        return rankPlayers(computeStats(ms, session.playerIds))
      }
      // 分场馆：只算这个场馆打过的比赛和在这里打过球的人
      const inPeriod = matchesInPeriod(sessions, matches, period)
      const at = venue ?? ''
      return rankPlayers(
        computeStats(
          matchesAtVenue(sessions, inPeriod, at),
          playerIdsAtVenue(sessions, inPeriod, at),
        ),
      )
    })()

    if (sortBy === 'winRate') return base
    // 只重排上榜的那批，场次不足的仍然沉在后面
    const ok = base.filter((r) => r.qualified)
    const no = base.filter((r) => !r.qualified)
    const key = (s: (typeof base)[number]) =>
      sortBy === 'mmr' ? (progressById.get(s.playerId)?.mmr ?? 0) : s.games
    return [...ok.sort((a, b) => key(b) - key(a) || b.winRate - a.winRate), ...no]
  }, [session, venue, period, sortBy, sessions, matches, progressById])

  /* 我在第几 —— 规格 §G 要的那条固定信息条 */
  const myRank = useMemo(() => {
    if (!meId) return null
    const ok = ranked.filter((r) => r.qualified)
    const i = ok.findIndex((r) => r.playerId === meId)
    if (i < 0) return null
    return { place: i + 1, stats: ok[i], ahead: i > 0 ? ok[i - 1] : null }
  }, [ranked, meId])

  /** 头像用角色，没建角色的人会自动退回名字色块 */
  const avatarsById = useMemo(
    () => new Map(avatars.map((a) => [a.playerId, a])),
    [avatars],
  )

  const champion = ranked.find((r) => r.qualified) ?? null
  /**
   * 只要有打过球的场馆就把这排显示出来。
   * 原来限定「超过 1 个场馆」才显示，结果一直在同一个球馆打的人
   * 整排按钮和「本馆之王」都看不到，会以为压根没有分场馆这回事。
   */
  const current = venues.find((v) => v.key === venue)
  const podium = ranked.filter((r) => r.qualified).slice(0, 3)

  return (
    <Screen>
      <TopBar
        title={t('排行榜', 'Leaderboard')}
        subtitle={
          session
            ? `${venueLabel(session.venue)} · ${formatDate(session.date)}`
            : `${current?.label ?? venueLabel(venue ?? '')} · ${t(...PERIOD_LABELS[period])}`
        }
        onBack={back}
      />
      <Body>
        {/*
          规格 §G：筛选收成几个可点的 Chip，不再在榜单上面先讲一段
          「按球馆分开算」。真想知道口径的人会往下翻到说明那一段。
        */}
        {!session && (
          <div className="flex flex-wrap gap-2">
            <FilterChip
              label={t(...PERIOD_LABELS[period])}
              active={period !== 'all'}
              onClick={() => setPicker('period')}
            />
            <FilterChip
              label={t(`按${SORT_LABELS[sortBy][0]}排`, `By ${SORT_LABELS[sortBy][1].toLowerCase()}`)}
              active={sortBy !== 'winRate'}
              onClick={() => setPicker('sort')}
            />
          </div>
        )}

        {/*
          赛季：「本赛季」那一档就是这一季的榜。说清楚还剩几天、
          结束时有什么 —— 没有这一句，本赛季和本季度看起来只是换了个名字。
        */}
        {!session && period === 'quarter' && (
          <div className="border-warning-600/30 bg-warning-50 rounded-card border px-4 py-3">
            <p className="text-ink-900 text-label font-semibold">
              {t(
                `🏆 ${seasonName(seasonOf(new Date()))} 赛季 · 还剩 ${daysLeft(seasonOf(new Date()))} 天`,
                `🏆 Season ${seasonName(seasonOf(new Date()))} · ${daysLeft(seasonOf(new Date()))} days left`,
              )}
            </p>
            <p className="text-ink-700 mt-0.5 text-caption">
              {t(
                `赛季结束时，全群（所有球馆合计）前三名拿永久称号，挂在个人页上。打满 ${SEASON_MIN_GAMES} 场才排名次。每季重新起跑，积分和段位不受影响。`,
                `When the season ends, the club’s top three (all venues) earn a permanent title on their profile. ${SEASON_MIN_GAMES} matches to qualify. Everyone restarts each season; points and tiers are untouched.`,
              )}
            </p>
          </div>
        )}

        {/* 前三名的领奖台。和全体排名共用一个，见 components/Podium */}
        {podium.length >= 3 && (
          <div className="border-line bg-surface shadow-card rounded-card border p-4">
            <Podium
              entries={podium.map((s) => ({
                id: s.playerId,
                name: names.get(s.playerId)?.name ?? t('已删除', 'Deleted'),
                avatar: avatarsById.get(s.playerId),
                /* 这一屏按胜率排，副标题就得说胜率 —— 全体那屏说的是 MMR */
                sub: `${percent(s.winRate)} · ${t(`${s.games} 场`, `${s.games} played`)}`,
              }))}
              onPick={(id) => push({ name: 'profile', playerId: id })}
            />
          </div>
        )}

        {/* 我在第几，以及离前面一名还差多少 */}
        {myRank && (
          <div className="border-brand-500/40 bg-brand-50 rounded-card border px-4 py-3">
            <p className="text-label">
              {t('你是第 ', 'You are ')}
              <span className="tnum font-bold">
                {t(`${myRank.place}`, `#${myRank.place}`)}
              </span>
              {t(' 名 · ', ' · ')}
              <span className="tnum">
                {t('积分', 'Points')} {progressById.get(myRank.stats.playerId)?.mmr ?? 0}
              </span>
              {myRank.ahead && (
                <>
                  {' · '}
                  {/* 差距要按当前排序口径说，否则按 MMR 排却告诉你差几个胜率，对不上 */}
                  {t(`距第 ${myRank.place - 1} 名还差 `, `${myRank.place - 1 === 1 ? '1st' : `#${myRank.place - 1}`} is ahead by `)}
                  <span className="tnum">
                    {sortBy === 'mmr'
                      ? `${(progressById.get(myRank.ahead.playerId)?.mmr ?? 0) - (progressById.get(myRank.stats.playerId)?.mmr ?? 0)} points`
                      : sortBy === 'games'
                        ? t(
                            `${myRank.ahead.games - myRank.stats.games} 场`,
                            `${myRank.ahead.games - myRank.stats.games} matches`,
                          )
                        : t(
                            `${percent(myRank.ahead.winRate - myRank.stats.winRate)} 胜率`,
                            `${percent(myRank.ahead.winRate - myRank.stats.winRate)} win rate`,
                          )}
                  </span>
                </>
              )}
            </p>
          </div>
        )}

        {/* 谁是这个场的第一 —— 挑战者一眼就知道该找谁 */}
        {!session && champion && (
          <Card className="border-brand-500/40 bg-brand-50">
            <div className="flex items-center gap-4">
              <span className="text-3xl">👑</span>
              <div className="min-w-0 flex-1">
                <Pill tone="brand">
                  {t(
                    `${current?.label ?? venueLabel(venue)}之王`,
                    `King of ${current?.label ?? venueLabel(venue)}`,
                  )}
                </Pill>
                <p className="mt-1.5 truncate text-xl font-bold">
                  {names.get(champion.playerId)?.name ?? t('已删除的球员', 'Deleted player')}
                </p>
                <p className="tnum text-sm text-ink-500">
                  {t(
                    `在这里打了 ${champion.games} 场 · 胜率 ${percent(champion.winRate)} · 净分 ${signed(champion.diff)}`,
                    `${champion.games} matches here · ${percent(champion.winRate)} wins · diff ${signed(champion.diff)}`,
                  )}
                </p>
              </div>
              <Avatar
                name={names.get(champion.playerId)?.name ?? '?'}
                avatar={avatarsById.get(champion.playerId)}
                playerId={champion.playerId}
                size="lg"
              />
            </div>
          </Card>
        )}

        {current && (
          <p className="text-xs text-ink-500">
            {t(
              `${current.sessionCount} 次球局 · ${current.matchCount} 场 · ${current.playerCount} 人在这里打过`,
              `${current.sessionCount} sessions · ${current.matchCount} matches · ${current.playerCount} players here`,
            )}
          </p>
        )}

        {ranked.length === 0 ? (
          <EmptyState
            icon="📊"
            title={
              venue !== null
                ? t('这个场馆还没有战绩', 'No results at this venue yet')
                : t('还没有打完的比赛', 'No finished matches yet')
            }
            hint={t(
              `排名按胜率排，同胜率看净分差；至少 ${RANK_MIN_GAMES} 场才上榜`,
              `Ranked by win rate, ties broken on point difference; ${RANK_MIN_GAMES} matches minimum`,
            )}
          />
        ) : (
          <>
            <RankTable
              ranked={ranked}
              playersById={names}
              progressById={progressById}
              avatarsById={avatarsById}
              minGames={RANK_MIN_GAMES}
              onPick={(playerId) => push({ name: 'profile', playerId })}
            />
            <p className="pt-2 pb-4 text-xs leading-relaxed text-ink-500">
              {t(
                '排名口径：胜率 ↓ → 净分差 ↓ → 场数 ↓。净分差 = 本人所在队伍的总得分 − 总失分，双打里搭档的表现也会算进你的净分差。',
                'Ranking: win rate ↓ → point difference ↓ → matches ↓. Point difference is your side\u2019s points for minus against, so in doubles your partner counts too.',
              )}
              <br />
              {t(
                `段位看积分：赢一场 +${WIN_POINTS}，输一场 −${LOSS_POINTS}，但扣到 0 就打住，不会变负。赢了积分比自己高的一队算爆冷，那一场拿 ${WIN_POINTS * UPSET_MULTIPLIER} 分。算的是跨场馆的整体水平，不会因为切换场馆而变。`,
                `Rank follows points: +${WIN_POINTS} a win, −${LOSS_POINTS} a loss, floored at 0 so it never goes negative. Beating a higher-points pair is an upset and pays ${WIN_POINTS * UPSET_MULTIPLIER}. Points reflect your overall level across every venue, so switching venue does not change them.`,
              )}
              {!session && (
                <>
                  <br />
                  {t(
                    `这里只统计在${current?.label ?? venueLabel(venue)}打的比赛，换个场馆名次会不一样。`,
                    `Only matches played at ${current?.label ?? venueLabel(venue)} count here — other venues rank differently.`,
                  )}
                </>
              )}
            </p>
          </>
        )}
      </Body>


      <Sheet open={picker === 'period'} onClose={() => setPicker(null)} title={t('看哪一段时间', 'Which period')}>
        <div className="space-y-2">
          {(['all', 'quarter', 'month'] as Period[]).map((p) => (
            <PickRow
              key={p}
              label={t(...PERIOD_LABELS[p])}
              active={period === p}
              onClick={() => {
                setPeriod(p)
                setPicker(null)
              }}
            />
          ))}
        </div>
      </Sheet>

      <Sheet open={picker === 'sort'} onClose={() => setPicker(null)} title={t('按什么排', 'Sort by')}>
        <div className="space-y-2">
          <PickRow
            label={t('胜率', 'Win rate')}
            meta={t('同胜率看净分差，再看场数', 'Ties broken on point difference, then matches')}
            active={sortBy === 'winRate'}
            onClick={() => {
              setSortBy('winRate')
              setPicker(null)
            }}
          />
          <PickRow
            label={t('积分', 'Points')}
            meta={t('整体水平，不随场馆和周期变', 'Overall level — same across venues and periods')}
            active={sortBy === 'mmr'}
            onClick={() => {
              setSortBy('mmr')
              setPicker(null)
            }}
          />
          <PickRow
            label={t('场次', 'Matches')}
            meta={t('谁来得最勤', 'Who turns up most')}
            active={sortBy === 'games'}
            onClick={() => {
              setSortBy('games')
              setPicker(null)
            }}
          />
        </div>
      </Sheet>
    </Screen>
  )
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-label whitespace-nowrap transition-colors',
        active
          ? 'border-brand-600 bg-brand-100 text-brand-600'
          : 'border-line bg-surface text-ink-700 active:bg-fill',
      )}
    >
      {label}
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor"
        strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  )
}

function PickRow({
  label,
  meta,
  active,
  onClick,
}: {
  label: string
  meta?: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left',
        active
          ? 'border-brand-500 bg-brand-100'
          : 'border-line bg-surface active:bg-fill',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {meta && <span className="text-ink-500 mt-0.5 block text-caption">{meta}</span>}
      </span>
      {active && <Pill tone="brand">{pick('当前', 'Current')}</Pill>}
    </button>
  )
}
