import { pick, useT } from '@/lib/i18n'
import { useEffect, useMemo, useState } from 'react'
import { isFull, rosterForSession, sessionMatches, useApp } from '@/store/useApp'
import { useNav } from '@/store/useNav'
import { useSocial } from '@/store/useSocial'
import { matchWinnerBySets } from '@/lib/ranking'
import {
  applyDispute,
  canVoid,
  CLEAR_CONFIRMATIONS,
  disputed,
  opponentConfirmed,
  scoreText,
  UNVOID,
  voided,
  withVoid,
} from '@/lib/confirm'
import { ConfirmScore } from '@/components/ConfirmScore'
import {
  Body,
  BottomBar,
  Button,
  Card,
  EmptyState,
  Pill,
  Screen,
  SectionTitle,
  Toggle,
  Segmented,
  Sheet,
  Stepper,
  TopBar,
  cx,
} from '@/components/ui'
import { Avatar } from '@/components/PlayerBits'
import { AddGuest } from '@/components/AddGuest'
import { notifyAddedToSession } from '@/lib/push'
import { VenueAddressLine } from '@/components/VenueAddress'
import { Announcements } from '@/components/Announcements'
import { ShareSessionButton } from '@/components/ShareSession'
import { activeGameIndex, gamesWon } from '@/lib/scoring'
import { duration, formatTime } from '@/lib/format'
import { pairingNotes, pickNextMatch, playerLoads } from '@/lib/rotation'
import {
  LOSS_POINTS,
  STAKE_COIN_LOSS,
  STAKE_MULTIPLIER,
  progressByPlayer,
  stakePending,
} from '@/lib/avatar'
import { RankChip } from '@/components/RankMedal'
import {
  buildSchedule,
  courtHolder,
  matchInput,
  queueOrder,
  sessionProgress,
  type SessionProgress,
} from '@/lib/sessionFormat'
import {
  FORMAT_LABELS,
  formatOf,
  pairingModeOf,
  PAIRING_MODE_HINTS,
  PAIRING_MODE_LABELS,
  type PairingMode,
  type Match,
  type MatchType,
  type Player,
  type Session,
} from '@/types'
import type { AvatarProfile } from '@/lib/avatar'

/* ------------------------------------------------------------------ *
 * 场地卡片
 * ------------------------------------------------------------------ */

/** 一只羽毛球，球头朝下。空场那张卡上唯一的图形 */
function Shuttle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        {/* 羽毛裙：上宽下窄的一段 */}
        <path d="M4.5 3.5h15l-3.4 9.5H7.9z" />
        <path d="M9.2 3.5 8 13M14.8 3.5 16 13M12 3.5v9.5" />
        {/* 球托 */}
        <path d="M7.9 13h8.2a4.1 4.1 0 0 1-8.2 0Z" />
      </g>
    </svg>
  )
}

/** 场地里的半边：这边那两个人。比分在上面那一行，两边共用一条基线 */
function CourtSide({
  ids,
  names,
  avatars,
  align,
}: {
  ids: string[]
  names: Map<string, Player>
  avatars?: Map<string, AvatarProfile>
  align: 'left' | 'right'
}) {
  return (
    <div
      className={cx(
        'flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1',
        align === 'right' ? 'justify-end' : 'justify-start',
      )}
    >
      {ids.map((id) => (
        <span key={id} className="flex min-w-0 items-center gap-1">
          <Avatar name={names.get(id)?.name ?? '?'} avatar={avatars?.get(id)} playerId={id} size="sm" />
          <span className="truncate text-caption text-on-court/85">
            {names.get(id)?.name ?? '?'}
          </span>
        </span>
      ))}
    </div>
  )
}

function TeamLine({
  ids,
  names,
  avatars,
  tone,
  score,
  leading,
}: {
  ids: string[]
  names: Map<string, Player>
  avatars?: Map<string, AvatarProfile>
  tone: 'teamA' | 'teamB'
  score?: number
  leading?: boolean
}) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={cx(
          'h-8 w-1 shrink-0 rounded-full',
          tone === 'teamA' ? 'bg-team-a' : 'bg-team-b',
        )}
      />
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {ids.map((id) => (
          <span key={id} className="flex min-w-0 items-center gap-1.5">
            <Avatar
              name={names.get(id)?.name ?? '?'}
              avatar={avatars?.get(id)}
              playerId={id}
              size="sm"
            />
            <span className="truncate text-[15px]">{names.get(id)?.name ?? '?'}</span>
          </span>
        ))}
      </div>
      {score !== undefined && (
        <span
          className={cx(
            'tnum shrink-0 text-2xl font-bold',
            leading ? 'text-ink-900' : 'text-ink-500',
          )}
        >
          {score}
        </span>
      )}
    </div>
  )
}

/** 进度条：只显示设了的项，没设的不占地方 */
function ProgressStrip({ progress }: { progress: SessionProgress }) {
  const bars = [
    progress.scheduleTotal !== undefined && {
      label: pick('赛程', 'Schedule'),
      text: pick(`第 ${progress.played} / ${progress.scheduleTotal} 场`, `${progress.played} / ${progress.scheduleTotal}`),
      ratio: progress.scheduleTotal
        ? progress.played / progress.scheduleTotal
        : 0,
    },
    progress.totalTarget && {
      label: pick('场数', 'Matches'),
      text: `${progress.played} / ${progress.totalTarget}`,
      ratio: progress.played / progress.totalTarget,
    },
    progress.durationTarget && {
      label: pick('时间', 'Time'),
      text: pick(`${progress.elapsedMinutes} / ${progress.durationTarget} 分钟`, `${progress.elapsedMinutes} / ${progress.durationTarget} min`),
      ratio: progress.elapsedMinutes / progress.durationTarget,
    },
    progress.perPlayerTarget && {
      label: pick('每人', 'Each'),
      text: pick(`最少 ${progress.perPlayerMin} / ${progress.perPlayerTarget} 场`, `min ${progress.perPlayerMin} / ${progress.perPlayerTarget}`),
      ratio: progress.perPlayerMin / progress.perPlayerTarget,
    },
  ].filter(Boolean) as { label: string; text: string; ratio: number }[]

  if (bars.length === 0) return null

  return (
    <Card className="space-y-2.5">
      {bars.map((b) => (
        <div key={b.label}>
          <div className="mb-1 flex items-baseline justify-between text-xs">
            <span className="text-ink-500">{b.label}</span>
            <span className="tnum text-ink-700">{b.text}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-fill">
            <div
              className="h-full rounded-full bg-brand-600 transition-[width]"
              style={{ width: `${Math.min(100, Math.max(0, b.ratio * 100))}%` }}
            />
          </div>
        </div>
      ))}
      {progress.estimatedMatchesLeft !== undefined && !progress.shouldWrapUp && (
        <p className="text-xs text-ink-500">
          {pick('按目前节奏，剩下的时间还够打 ', 'At this pace there is still room for ')}
          <span className="font-semibold text-brand-600">
            {pick(`${progress.estimatedMatchesLeft} 场`, `${progress.estimatedMatchesLeft} matches`)}
          </span>
        </p>
      )}
    </Card>
  )
}

/**
 * 打完的一场，带一个「退回」出口。
 *
 * 比分按局列出来，一眼能认出是不是记错的那一场 ——
 * 光看双方名字的话，同样四个人打过好几场，分不清要退哪一场。
 */
function FinishedRow({
  match,
  names,
  onReopen,
  onAccept,
  isAdmin,
  onVoid,
  onUnvoid,
}: {
  match: Match
  names: Map<string, Player>
  onReopen: () => void
  /** 采纳某个人报的比分。传他的球员 id */
  onAccept: (by: string) => void
  /** 只有管理员看得到作废那个出口 */
  isAdmin: boolean
  onVoid: () => void
  onUnvoid: () => void
}) {
  const winner = matchWinnerBySets(match)
  const side = (ids: string[], team: 'A' | 'B') => (
    <span
      className={cx(
        'min-w-0 flex-1 truncate text-sm',
        winner === team ? 'font-semibold text-brand-600' : 'text-ink-700',
      )}
    >
      {ids.map((id) => names.get(id)?.name ?? '?').join(' / ')}
    </span>
  )
  const isVoid = voided(match)
  return (
    <div
      className={cx(
        'rounded-xl border px-3 py-2.5',
        /* 作废那一场整行压暗：一眼看得出它和别的不是一回事 */
        isVoid ? 'border-line bg-fill opacity-70' : 'border-line bg-surface',
      )}
    >
      <div className="flex items-center gap-2">
        <span className="tnum shrink-0 text-xs text-ink-500">#{match.seq}</span>
        {side(match.teamA, 'A')}
        <span
          className={cx(
            'tnum shrink-0 text-sm text-ink-700',
            /* 比分划掉。这一场的数字还在，但它不再是任何人的战绩 */
            isVoid && 'line-through',
          )}
        >
          {match.games.map((g) => `${g.a}-${g.b}`).join(' ')}
        </span>
        {side(match.teamB, 'B')}
      </div>

      {/*
        作废了就把话说全。

        一场球从四个人的战绩里消失，如果只是悄悄变灰，那四个人只会
        以为 App 算错了，然后来问你为什么胜率不对。所以这一行要同时
        答三件事：它不算数了、为什么、谁做的决定。
      */}
      {isVoid && (
        <p className="text-ink-500 mt-1.5 text-xs">
          {pick(
            '这一场作废了，谁的战绩里都不算 —— 两边报的比分对不上，管理员不在场判不了谁对。',
            'This match is void and counts for nobody — the two sides reported different scores and an admin was not there to judge.',
          )}
        </p>
      )}
      {/*
        有人说这个数不对。摆在「退回去改」正上方 —— 这一行要做的事
        就是那个按钮，两者隔开的话，看到的人还得自己想下一步是什么。

        提异议的人写名字，不写「有人」：一场四个人，不说是谁的话，
        拿着手机的那个只能挨个问过去。
      */}
      {(match.disputes ?? []).map((d) => {
        const who = names.get(d.by)?.name ?? '?'
        return (
          <div key={d.by} className="mt-1.5">
            <p className="text-danger-600 text-xs">
              {pick(
                `${who} 说应该是 ${scoreText(d.games)}`,
                `${who} says it was ${scoreText(d.games)}`,
              )}
            </p>
            {/*
              一个按钮就改完。这是这一整套里真正省事的那一下 ——
              争议多半是手滑多点了一分，对方把数报出来，看一眼就认得。
              改完这一场的确认全部作废，大家重新认一次（见 applyDispute）。
            */}
            <button className="text-brand-600 mt-0.5 text-xs" onClick={() => onAccept(d.by)}>
              {pick(`改成 ${scoreText(d.games)} ›`, `Change it to ${scoreText(d.games)} ›`)}
            </button>
          </div>
        )
      })}
      {/* 老版本那种只说「不对」、没说是多少的。显示，但没法一键改 */}
      {(match.disputedBy ?? []).length > 0 && (
        <p className="text-danger-600 mt-1.5 text-xs">
          {pick(
            `${(match.disputedBy ?? []).map((id) => names.get(id)?.name ?? '?').join('、')} 说这个比分不对`,
            `${(match.disputedBy ?? []).map((id) => names.get(id)?.name ?? '?').join(', ')} says this score is wrong`,
          )}
        </p>
      )}
      <button
        className="mt-1.5 text-xs text-brand-600"
        onClick={onReopen}
      >
        {pick('记错了，退回去改 ›', 'Wrong score? Send it back ›')}
      </button>

      {/* ---------------------------------------------------------- *
        仲裁那一下。只有管理员看得到，而且**只在有人提过异议的场次上**
        出现 —— 没有这个限制的话，它就成了一个「随时抹掉任何一场」的
        按钮，那不是仲裁，是改历史。

        摆在「退回去改」下面，顺序就是该试的顺序：先看看能不能改成
        双方都认的那个数，实在谈不拢才作废。
      * ---------------------------------------------------------- */}
      {isAdmin && canVoid(match) && (
        <button className="text-danger-600 ml-3 mt-1.5 text-xs" onClick={onVoid}>
          {pick('谈不拢？作废这一场 ›', 'Deadlocked? Void this match ›')}
        </button>
      )}
      {isAdmin && isVoid && (
        <button className="text-brand-600 ml-3 mt-1.5 text-xs" onClick={onUnvoid}>
          {pick('恢复这一场 ›', 'Restore this match ›')}
        </button>
      )}
      {/*
        对手确认过。只在没人提异议时显示 —— 两个标记同时挂着
        （「有人说不对」+「对手确认过」）是真实可能的，但一起摆出来
        只会让人不知道该信哪个。异议更要紧，让它盖住这个。
      */}
      {!disputed(match) && opponentConfirmed(match) && (
        <p className="text-ink-500 mt-1 text-xs">
          {pick('✓ 对手确认过比分', '✓ Opponent confirmed the score')}
        </p>
      )}
    </div>
  )
}

/** 已打了多久。一分钟走一次就够，别为了秒针每秒重渲染整块看板 */
function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])
  return <>{pick(`已打 ${duration(Date.now() - since)}`, `${duration(Date.now() - since)} in`)}</>
}

function CourtCard({
  index,
  match,
  session,
  names,
  avatars,
  onScore,
  onArrange,
  onManage,
  arranging,
  holder,
  fullyBooked,
}: {
  index: number
  match: Match | undefined
  session: Session
  names: Map<string, Player>
  avatars?: Map<string, AvatarProfile>
  onScore: () => void
  onArrange: () => void
  onManage: () => void
  arranging: boolean
  holder?: { ids: string[]; streak: number } | null
  /** 场上一个空闲的人都没有：现在排下去，还是刚下场那几个 */
  fullyBooked?: boolean
}) {
  if (!match) {
    /* 空场是这一屏上最要紧的一件事，按钮就该是大号的 */
    return (
      <Card className="border-dashed">
        <div className="flex items-center justify-between gap-2">
          <p className="text-ink-700 text-title">{pick(`${index + 1} 号场`, `Court ${index + 1}`)}</p>
          <Pill tone="neutral">{pick('空闲', 'Free')}</Pill>
        </div>
        {/*
          空场上画一只球，是为了让这张卡和旁边那片深绿的场地看起来
          是同一类东西 —— 一张只有文字的卡摆在球场旁边，像是提示条，
          不像「这也是一片场地，只是还没人上」。
        */}
        <div className="border-line bg-fill mt-3 flex flex-col items-center rounded-card border border-dashed px-4 py-5 text-center">
          <Shuttle className="text-ink-300 size-9" />
          <p className="text-ink-700 mt-2 text-label">
            {pick('该场地暂未安排比赛', 'Nothing on this court yet')}
          </p>
        </div>
        {/*
          满载警告。
          8 个人 2 片场就是满载：这一片打完时，另一片那 4 个还在打，
          能挑的只有刚下场这 4 个 —— 于是两拨人各自在各自那片场循环，
          一晚上都掺不到一起。这不是算法挑得不好，是没人可挑。

          （量过：8 人 2 场，24 场里只出现过 2 种四人组；9 个人就跳到 13 种。）

          所以这里不自作主张替他等，只把「现在排会发生什么」说出来 ——
          要继续打就继续，想换人就等一下。这是场上的人该做的决定。
        */}
        {fullyBooked && (
          <div className="border-warning-600/30 bg-warning-50 mt-3 rounded-card border px-3 py-2.5">
            <p className="text-warning-600 text-label font-semibold">
              {pick('现在只有刚下场那几个有空', 'Only the players who just finished are free')}
            </p>
            <p className="text-ink-700 mt-0.5 text-caption">
              {pick(
                '现在排，还是他们。等另一片也打完再排，两边的人才换得开 —— 或者多来一个人，就不会卡住了。',
                'Arranging now gives you the same four again. Wait for the other court to finish and both sides can swap — or one more player fixes it for good.',
              )}
            </p>
          </div>
        )}
        <Button
          variant="primary"
          size="lg"
          block
          className="mt-3"
          onClick={onArrange}
          disabled={arranging}
        >
          {pick('安排下一场', 'Set up next match')}
        </Button>
      </Card>
    )
  }

  const gi = activeGameIndex(match, session.rules)
  const g = match.games[gi]
  const sets = gamesWon(match.games, session.rules)

  return (
    <Card>
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-brand-600 flex items-baseline gap-2 text-title">
          {pick(`${index + 1} 号场`, `Court ${index + 1}`)}
          {/* 已打时长：场地按小时算钱，「这场打多久了」是每晚都要问的 */}
          {match.startedAt && (
            <span className="tnum text-ink-500 text-caption font-normal">
              <Elapsed since={match.startedAt} />
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          {holder && holder.streak > 0 && (
            <Pill tone="brand">{pick(`守场 ${holder.streak} 连胜`, `Holding · ${holder.streak} in a row`)}</Pill>
          )}
          {session.rules.bestOf === 3 && (
            <Pill>
              {pick(`第 ${gi + 1} 局 · ${sets.A}:${sets.B}`, `Game ${gi + 1} · ${sets.A}:${sets.B}`)}
            </Pill>
          )}
          <Pill tone="brand">{pick('进行中', 'Live')}</Pill>
          <button
            onClick={onManage}
            aria-label={pick('调整这一场', 'Adjust this match')}
            className="-mr-1 flex size-8 items-center justify-center rounded-lg text-ink-500 active:bg-fill"
          >
            ⋯
          </button>
        </div>
      </div>

      {/*
        真的画一片场地出来，比分摆在场中间。
        场上的人隔着几米看这块屏，要认的只有两个数 —— 深绿底上一对
        大白字，走过去也读得到；原来那两行「名字 + 小号比分」是坐着
        看手机的排版，站在场边看就得眯眼睛。
        名字没丢，压在比分下面，每边一行。
      */}
      <div className="bg-court text-on-court relative overflow-hidden rounded-card px-4 py-4">
        <svg
          viewBox="0 0 200 120"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.18]"
          preserveAspectRatio="none"
          aria-hidden
        >
          <g fill="none" stroke="currentColor" strokeWidth="1">
            <rect x="10" y="10" width="180" height="100" />
            <rect x="10" y="22" width="180" height="76" />
            <path d="M100 10v100" strokeWidth="2" />
            <path d="M46 10v100M154 10v100M10 60h180" />
          </g>
        </svg>

        {/*
          比分和名字分成上下两行，不是左右两块各管各的 ——
          同一行里两个数字才共用一条基线，两位数和一位数摆在一起
          （21 : 7）也不会一高一低。
        */}
        <div className="relative flex items-baseline justify-center gap-3">
          <span
            className={cx(
              'tnum flex-1 text-right text-display leading-none',
              (g?.a ?? 0) >= (g?.b ?? 0) ? 'text-on-court' : 'text-on-court/55',
            )}
          >
            {g?.a ?? 0}
          </span>
          <span className="shrink-0 text-h2 text-on-court/45">:</span>
          <span
            className={cx(
              'tnum flex-1 text-left text-display leading-none',
              (g?.b ?? 0) >= (g?.a ?? 0) ? 'text-on-court' : 'text-on-court/55',
            )}
          >
            {g?.b ?? 0}
          </span>
        </div>

        <div className="relative mt-2.5 flex items-start gap-3">
          <CourtSide ids={match.teamA} names={names} avatars={avatars} align="right" />
          <span className="w-3 shrink-0" aria-hidden />
          <CourtSide ids={match.teamB} names={names} avatars={avatars} align="left" />
        </div>

        {/* 场上唯一的柠檬绿：这一屏要人做的下一件事就是它 */}
        <button
          onClick={onScore}
          className="bg-accent text-on-accent active:bg-accent-press relative mx-auto mt-4 flex h-11 items-center rounded-full px-7 text-title"
        >
          {pick('记分', 'Score')}
        </button>
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ *
 * 主屏
 * ------------------------------------------------------------------ */

export function SessionBoard({ sessionId }: { sessionId: string }) {
  const t = useT()
  const session = useApp((s) => s.sessions.find((x) => x.id === sessionId))
  const allMatches = useApp((s) => s.matches)
  const players = useApp((s) => s.players)
  const avatars = useApp((s) => s.avatars)
  const addMatch = useApp((s) => s.addMatch)
  const addMatches = useApp((s) => s.addMatches)
  const updateMatch = useApp((s) => s.updateMatch)
  const deleteMatch = useApp((s) => s.deleteMatch)
  const updateSession = useApp((s) => s.updateSession)
  const endSession = useApp((s) => s.endSession)
  const leaveSession = useApp((s) => s.leaveSession)
  const kickPlayer = useApp((s) => s.kickPlayer)
  const approveJoin = useApp((s) => s.approveJoin)
  const rejectJoin = useApp((s) => s.rejectJoin)
  const hostAdd = useApp((s) => s.hostAdd)
  const meId = useApp((s) => s.meId)

  const push = useNav((s) => s.push)
  const resetTo = useNav((s) => s.resetTo)
  const replace = useNav((s) => s.replace)

  /**
   * 配对时的实力平衡看 MMR，而且要用「所有球局」的战绩算 ——
   * MMR 是跨球局的整体水平，只看今晚这一场配不准。
   */
  /** 头像用角色，没建角色的人自动退回名字色块 */
  const avatarsById = useMemo(
    () => new Map(avatars.map((a) => [a.playerId, a])),
    [avatars],
  )

  /*
   * 全场人的段位和 MMR，一次算完。
   *
   * progressByPlayer 是把所有比赛按时间重放一遍算出来的 —— 十几个人
   * 各调一次就是重放十几遍。这里存整份 Progress，排场逻辑要的 mmr
   * 和等待区要显示的段位都从这一份里取。
   */
  const progressById = useMemo(() => progressByPlayer(allMatches), [allMatches])

  const mmrById = useMemo(() => {
    const map = new Map<string, number>()
    for (const [id, prog] of progressById) map.set(id, prog.mmr)
    return map
  }, [progressById])

  // 配对模式跟着球局走，打到一半也能换 —— 后面排的场立刻按新口径来
  const pairingMode = session ? pairingModeOf(session) : 'balanced'

  const [nextType, setNextType] = useState<MatchType | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** 退不掉时的说明（打过球的人退不掉），按下去必须有回音 */
  const [leaveNote, setLeaveNote] = useState<string | null>(null)
  const [endOpen, setEndOpen] = useState(false)
  const [managing, setManaging] = useState<Match | null>(null)
  const [swapping, setSwapping] = useState<{ match: Match; playerId: string } | null>(null)
  const [pickingRest, setPickingRest] = useState<Player | null>(null)
  const [mustInclude, setMustInclude] = useState<string[]>([])
  const [showAllSchedule, setShowAllSchedule] = useState(false)
  const [showAllFinished, setShowAllFinished] = useState(false)
  const [adding, setAdding] = useState(false)
  const [pairOpen, setPairOpen] = useState(false)
  const [capOpen, setCapOpen] = useState(false)

  // 名册要带上友谊赛的客队 —— 他们不在正式球员名单里，但看板得叫得出名字
  const names = useMemo(
    () => rosterForSession(players, session),
    [players, session],
  )
  const matches = useMemo(
    () => (session ? sessionMatches(allMatches, session.id) : []),
    [allMatches, session],
  )

  // 设了时长上限时进度条要自己走，每 30 秒重算一次就够了
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!session?.endCondition?.durationMinutes) return
    if (session.status !== 'active') return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [session?.endCondition?.durationMinutes, session?.status])

  if (!session) {
    return (
      <Screen>
        <TopBar title={t('球局不存在', 'Session not found')} onBack={() => resetTo({ name: 'home' })} />
        <Body>
          <EmptyState title={t('这个球局已经被删掉了', 'This session was deleted')} />
        </Body>
      </Screen>
    )
  }

  const type = nextType ?? session.defaultType
  const restingIds = session.restingIds ?? []

  /*
   * 我是不是开这一场的人。审批和踢人两件事都只归他。
   *
   * 老球局没有 createdBy，那就谁都不是主 —— 这两个入口整块不出现。
   * 不能退成「谁都算主」：这一场是全马来西亚都看得见的，
   * 那等于把踢人的按钮发给了所有人。
   */
  const iAmHost = Boolean(meId && session.createdBy && meId === session.createdBy)

  /**
   * 这个人还踢得动吗 —— 打过球的踢不掉。
   * 和「自己退出」同一条规矩：他那几场比赛还在，人从名单上没了，
   * 排行榜和 AA 分账就会挂着一个不在名单里的人。
   */
  const kickable = (playerId: string) =>
    !allMatches.some(
      (m) =>
        m.sessionId === session.id &&
        (m.teamA.includes(playerId) || m.teamB.includes(playerId)),
    )

  /** 排队等通过的人。只有开局的人要处理他们 */
  const pending = (session.pendingIds ?? [])
    .map((id) => names.get(id))
    .filter((p): p is Player => Boolean(p))
  /*
   * 友谊赛的出场人 = 主队（正式球员）+ 客队（只属于这场的客人）。
   * 客队不在 session.playerIds 里，所以要单独接上去，否则自动排场找不到人。
   */
  const guests = session.friendly?.awayPlayers ?? []
  const attending = [
    ...session.playerIds
      .map((id) => names.get(id))
      .filter((p): p is Player => Boolean(p)),
    ...guests
      .map((g) => names.get(g.id))
      .filter((p): p is Player => Boolean(p)),
  ]

  /** 友谊赛：谁是主队谁是客队，交给配对算法当硬约束 */
  const clubOf = session.friendly
    ? new Map<string, 'home' | 'away'>([
        ...session.playerIds.map((id) => [id, 'home'] as const),
        ...guests.map((g) => [g.id, 'away'] as const),
      ])
    : undefined

  const live = matches.filter((m) => m.status === 'playing')
  const queued = matches.filter((m) => m.status === 'queued')
  const finished = matches.filter((m) => m.status === 'done')

  const busyIds = [...live, ...queued].flatMap((m) => [...m.teamA, ...m.teamB])
  const onCourt = new Map(live.map((m) => [m.courtIndex, m]))

  const format = formatOf(session)

  /** 友谊赛实时比分：teamA 一定是主队，配对时就这么约束的 */
  const clubScore = finished.reduce(
    (acc, m) => {
      const w = matchWinnerBySets(m)
      if (w === 'A') acc.home += 1
      else if (w === 'B') acc.away += 1
      return acc
    },
    { home: 0, away: 0 },
  )
  const progress = sessionProgress(session, matches, now)

  const loads = playerLoads(attending, matches)
  const loadById = new Map(loads.map((l) => [l.playerId, l]))

  /** 这一场凭什么是这四个人 */
  const notesFor = (m: Match) =>
    pairingNotes(
      m.teamA,
      m.teamB,
      (id) => mmrById.get(id) ?? 0,
      loadById,
      (id) => names.get(id)?.name ?? '?',
    )

  /*
   * 满载：空闲的人正好只够凑一场，而且还有人在别的场上打。
   *
   * 8 个人 2 片场就是这个状态。这一片打完时另一片还在打，
   * 于是能挑的只有刚下场那 4 个 —— 排出来必然还是他们。
   * 两拨人各自在各自那片场循环，一晚上掺不到一起。
   *
   * 这不是算法挑得不好，是没人可挑。量过：8 人 2 场，24 场里只出现过
   * 2 种四人组；9 个人就跳到 13 种。所以看板上要把这件事说出来，
   * 不然人只会觉得「这 App 排场有毛病」。
   *
   * 车轮赛不算在内 —— 它本来就是「赢的留场、输的排队尾」，
   * 同一批人连着打正是规则本身。
   */
  const fullyBooked =
    format !== 'king' &&
    busyIds.length > 0 &&
    attending.length - restingIds.length - busyIds.length ===
      (type === 'singles' ? 2 : 4)

  // 车轮赛的等待区就是排队顺序（最久没上场的在前），不是按已打场数排
  const waiting =
    format === 'king'
      ? queueOrder(attending, matches, {
          excludeIds: restingIds,
          busyIds,
        })
          .map((id) => loadById.get(id))
          .filter((l): l is NonNullable<typeof l> => Boolean(l))
      : loads.filter(
          (l) =>
            !busyIds.includes(l.playerId) && !restingIds.includes(l.playerId),
        )

  /*
   * 场上/已排队的人，按已打场数排在等待区后面。
   *
   * 原来这一栏只列没在场上的人，于是「谁被晾着」根本看不出来 ——
   * 想确认某个人是不是一直没轮到，只能自己数。
   * 全部列出来之后，最上面就是最该上的，最下面就是打得最多的，
   * 一眼能看出公不公平；觉得不对就点谁「下一场必上」。
   */
  const onCourtLoads = loads.filter(
    (l) => busyIds.includes(l.playerId) && !restingIds.includes(l.playerId),
  )

  function buildMatch(
    pairing: { teamA: string[]; teamB: string[]; type: MatchType },
    courtIndex: number | null,
  ) {
    // 谁先发球现场猜边决定，这里随机一次
    const servingTeam = Math.random() < 0.5 ? 'A' : 'B'
    return addMatch({
      sessionId: session!.id,
      courtIndex,
      type: pairing.type,
      teamA: pairing.teamA,
      teamB: pairing.teamB,
      // 标在比赛上，统计那边一处就能过滤掉，不会漏
      friendly: session!.friendly ? true : undefined,
      games: [
        {
          a: 0,
          b: 0,
          points: [],
          serveInit: {
            servingTeam,
            rightA: pairing.teamA[0],
            rightB: pairing.teamB[0],
          },
        },
      ],
      status: courtIndex === null ? 'queued' : 'playing',
      startedAt: courtIndex === null ? undefined : Date.now(),
    })
  }

  /**
   * 排下一场。
   *
   * 这里必须从 store 现取状态，不能用渲染闭包里的 matches：
   * 连点两下（或先点 1 号场再点 2 号场）时组件还没重渲染，
   * 用旧的 busyIds 会把同一个人同时排进两片场。
   */
  function arrange(target: number | 'auto' | 'queue') {
    setNotice(null)
    const fresh = sessionMatches(useApp.getState().matches, session!.id)
    const liveNow = fresh.filter((m) => m.status === 'playing')
    const queuedNow = fresh.filter((m) => m.status === 'queued')
    const occupied = new Set(liveNow.map((m) => m.courtIndex))

    let courtIndex: number | null
    if (target === 'queue') {
      courtIndex = null
    } else if (target === 'auto') {
      courtIndex = courts.find((i) => !occupied.has(i)) ?? null
    } else {
      if (occupied.has(target)) return // 这片场刚被上一次点击占掉了
      courtIndex = target
    }

    // 已经预排好的就直接上场，不用再算
    if (courtIndex !== null && queuedNow.length > 0) {
      updateMatch(queuedNow[0].id, {
        courtIndex,
        status: 'playing',
        startedAt: Date.now(),
      })
      return
    }

    const busyNow = [...liveNow, ...queuedNow].flatMap((m) => [
      ...m.teamA,
      ...m.teamB,
    ])

    // 车轮赛的公平性完全由队列决定，不能用平衡算法配对，
    // 否则会越过等最久的人。空场时就按队头顺序直接组队。
    if (format === 'king') {
      const teamSize = type === 'singles' ? 1 : 2
      const queue = queueOrder(attending, fresh, {
        excludeIds: restingIds,
        busyIds: busyNow,
      })
      if (queue.length < teamSize * 2) {
        setNotice(t(`排队区只有 ${queue.length} 人，还开不了一场`, `Only ${queue.length} waiting — not enough for a match`))
        return
      }
      buildMatch(
        {
          teamA: queue.slice(0, teamSize),
          teamB: queue.slice(teamSize, teamSize * 2),
          type,
        },
        courtIndex,
      )
      return
    }

    const { pairing, reason } = pickNextMatch({
      attending,
      matches: fresh,
      busyIds: busyNow,
      excludeIds: restingIds,
      mustInclude,
      type,
      mmrById,
      pairingMode,
      clubOf,
    })
    if (!pairing) {
      setNotice(reason ?? t('排不出下一场', 'Could not arrange the next match'))
      return
    }
    buildMatch(pairing, courtIndex)
    setMustInclude([])
  }

  function reshuffle(match: Match) {
    // 把这一场先摘出去再重算，否则算法会把当前这四个人也算进历史
    const others = sessionMatches(useApp.getState().matches, session!.id).filter(
      (m) => m.id !== match.id,
    )
    const otherBusy = others
      .filter((m) => m.status !== 'done')
      .flatMap((m) => [...m.teamA, ...m.teamB])
    const { pairing, reason } = pickNextMatch({
      attending,
      matches: others,
      busyIds: otherBusy,
      excludeIds: restingIds,
      type: match.type,
      mmrById,
      pairingMode,
      clubOf,
    })
    if (!pairing) {
      setNotice(reason ?? t('重排失败', 'Could not reshuffle'))
      return
    }
    updateMatch(match.id, {
      teamA: pairing.teamA,
      teamB: pairing.teamB,
      games: [
        {
          a: 0,
          b: 0,
          points: [],
          serveInit: {
            servingTeam: Math.random() < 0.5 ? 'A' : 'B',
            rightA: pairing.teamA[0],
            rightB: pairing.teamB[0],
          },
        },
      ],
    })
    setManaging(null)
  }

  function swapPlayer(match: Match, outId: string, inId: string) {
    const swap = (team: string[]) => team.map((id) => (id === outId ? inId : id))
    const teamA = swap(match.teamA)
    const teamB = swap(match.teamB)
    updateMatch(match.id, {
      teamA,
      teamB,
      games: [
        {
          a: 0,
          b: 0,
          points: [],
          serveInit: {
            servingTeam: match.games[0]?.serveInit?.servingTeam ?? 'A',
            rightA: teamA[0],
            rightB: teamB[0],
          },
        },
      ],
    })
    setSwapping(null)
    setManaging(null)
  }

  /**
   * 把打完的一场退回场上。
   *
   * 按错「结束」是最常发生的事 —— 尤其是没人盯着手机、事后补分的那几场。
   * 退回之后这一场立刻从 MMR、金币和排行榜里消失（那些都是从
   * status === 'done' 的比赛实时算的），改完分再结束一次就对了。
   *
   * 得先找一片空场：直接退回去的话，同一片场上会同时挂着两场，
   * 界面按 courtIndex 取，后面那场会被前面那场盖掉、点不开。
   */
  /*
   * 仲裁用的两样：我是不是管理员、我的账号 id（作废要记是谁做的决定）。
   * 不是管理员的话下面那个按钮根本不出现。
   */
  const social = useSocial()
  const isAdmin = social.isAdmin
  const meUid = social.meUid
  /* 正要作废哪一场。null = 没在作废 */
  const [voiding, setVoiding] = useState<Match | null>(null)

  const reopenMatch = (match: Match) => {
    const free = courts.find((i) => !onCourt.has(i))
    if (free === undefined) {
      setNotice(t('场上都满了，先把某一场打完或取消，再退回这一场', 'All courts are busy — finish or cancel one first'))
      return
    }
    updateMatch(match.id, {
      status: 'playing',
      endedAt: undefined,
      courtIndex: free,
      /*
       * 之前的确认和异议一起作废。它们是对**那一个**比分说的 ——
       * 留着的话，「对手确认过」会跟着一个根本没人看过的新比分走。
       */
      ...CLEAR_CONFIRMATIONS,
    })
    push({ name: 'score', matchId: match.id })
  }

  /**
   * 中途加人。迟到的人开局时不用先勾上，来了再加。
   * 已打场数从 0 算起，公平轮转会优先把他排上去 —— 这正是我们要的。
   */
  const addToSession = (playerId: string) => {
    const fresh = useApp.getState().sessions.find((x) => x.id === sessionId)
    if (!fresh) return
    if (fresh.playerIds.includes(playerId)) return
    // 客人一样占位置，上限对他们同样有效
    if (isFull(fresh)) return
    updateSession(sessionId, { playerIds: [...fresh.playerIds, playerId] })
    setAdding(false)
  }

  const toggleResting = (playerId: string) => {
    // 同样从 store 现取，连续标记几个人休息时不会互相覆盖
    const current =
      useApp.getState().sessions.find((x) => x.id === sessionId)?.restingIds ?? []
    updateSession(sessionId, {
      restingIds: current.includes(playerId)
        ? current.filter((id) => id !== playerId)
        : [...current, playerId],
    })
    setPickingRest(null)
  }

  const toggleMustInclude = (playerId: string) => {
    setMustInclude((s) =>
      s.includes(playerId) ? s.filter((x) => x !== playerId) : [...s, playerId],
    )
    setPickingRest(null)
  }

  /** 参与自动排场的人：出席且没在休息 */
  const schedulable = attending.filter((p) => !restingIds.includes(p.id))

  /** 还能加进来的人：没归档、还不在这一局里 */
  const attendingIds = new Set(attending.map((p) => p.id))

  /**
   * 有人提前走、有人晚到之后重排剩余赛程。
   * 只删还没打的，已经打完的一场都不动，并且把已打记录喂回算法，
   * 免得重新生成后又撞回刚打过的搭档。
   */
  function regenerateSchedule() {
    const fresh = sessionMatches(useApp.getState().matches, session!.id)
    const done = fresh.filter((m) => m.status === 'done')
    fresh.filter((m) => m.status === 'queued').forEach((m) => deleteMatch(m.id))

    const target = session!.rotationPerPlayer ?? 6
    const playedCounts = schedulable.map(
      (p) =>
        done.filter((m) => m.teamA.includes(p.id) || m.teamB.includes(p.id))
          .length,
    )
    const minPlayed = playedCounts.length ? Math.min(...playedCounts) : 0
    const left = Math.max(1, target - minPlayed)

    const schedule = buildSchedule({
      attending: schedulable,
      courtCount: session!.courtCount,
      type: session!.defaultType,
      perPlayer: left,
      history: done,
      mmrById,
      pairingMode,
      clubOf,
    })
    if (!schedule.pairings.length) {
      setNotice(schedule.reason ?? t('排不出剩余赛程', 'Could not rebuild the schedule'))
      return
    }
    addMatches(schedule.pairings.map((p) => matchInput(p, session!.id, null)))
    setNotice(t(`已按现在的 ${schedulable.length} 人重排了 ${schedule.pairings.length} 场`, `Rebuilt ${schedule.pairings.length} matches for the current ${schedulable.length} players`))
  }

  /** 轮转赛：在赛程后面再接几场 */
  function appendSchedule(count: number) {
    const fresh = sessionMatches(useApp.getState().matches, session!.id)
    const schedule = buildSchedule({
      attending: schedulable,
      courtCount: session!.courtCount,
      type: session!.defaultType,
      perPlayer: 1,
      total: count,
      history: fresh,
      mmrById,
      pairingMode,
      clubOf,
    })
    if (!schedule.pairings.length) {
      setNotice(schedule.reason ?? t('排不出更多场次', 'Could not add more matches'))
      return
    }
    addMatches(schedule.pairings.map((p) => matchInput(p, session!.id, null)))
  }

  /** 自由模式 / 车轮赛：把上限往后推 */
  function extendLimit() {
    const fresh = useApp.getState().sessions.find((x) => x.id === sessionId)
    if (!fresh) return
    const end = { ...(fresh.endCondition ?? {}) }
    if (end.totalMatches) end.totalMatches += 5
    if (end.durationMinutes) end.durationMinutes += 30
    updateSession(sessionId, { endCondition: end })
  }

  const courts = Array.from({ length: session.courtCount }, (_, i) => i)
  const full = isFull(session)

  return (
    <Screen>
      <TopBar
        title={session.venue || t('球局', 'Session')}
        subtitle={t(
          /*
            几点开打排在最前面：外人点进来看这一局能不能加入，
            第一眼要的就是这个。老球局没有时间，那一段就整个不出现。
          */
          `${formatTime(session.time) ? `${formatTime(session.time)} · ` : ''}${t(...FORMAT_LABELS[format])} · ${session.rules.pointsToWin} 分制 · ${attending.length} 人 · 已打 ${finished.length} 场`,
          `${formatTime(session.time) ? `${formatTime(session.time)} · ` : ''}${t(...FORMAT_LABELS[format])} · to ${session.rules.pointsToWin} · ${attending.length} players · ${finished.length} played`,
        )}
        onBack={() => resetTo({ name: 'home' })}
        right={
          <div className="flex items-center gap-2">
            {/* 分享摆在「结束」旁边：开完局第一件事就是叫人来 */}
            <ShareSessionButton session={session} />
            <Button size="sm" variant="ghost" onClick={() => setEndOpen(true)}>
              {t('结束', 'End')}
            </Button>
          </div>
        }
      />

      <Body>
        {/*
          点着链接进来、但还不在名单上的人。

          在这之前，加入只能从首页那张「正在进行的球局」卡片上按 ——
          而顺着分享链接进来的人是直接落在这一屏的，那张卡他根本没看见，
          站在这里除了看别人打球什么也做不了。
        */}
        <JoinBar session={session} />
        <StakeBar session={session} />
        {/*
          比分对不对。摆在加注下面 —— 加注那条是「球开不了」，
          这条是「已经打完了」，前者更急。
        */}
        <ConfirmScore session={session} />
        {/* 怎么去 —— 只在有人填过地址时出现，没填就当它不存在 */}
        <VenueAddressLine venue={session.venue} />
        {/*
          局内消息。只有在这一局里的人看得见、也只有他们发得了 ——
          「六点半改去力天」对不来的人是噪音。
          外人点进来看这一局能不能加入时，看到的是纯净的球局信息。
        */}
        {meId && session.playerIds.includes(meId) && (
          <Announcements sessionId={session.id} />
        )}
        {progress.shouldWrapUp && (
          <div className="rounded-card border border-brand-500 bg-brand-100 px-4 py-3.5">
            <p className="font-semibold text-brand-600">{progress.wrapUpReason}</p>
            {progress.unmetFloor && (
              <p className="mt-1 text-sm text-warning-600">{progress.unmetFloor}</p>
            )}
            <div className="mt-3 flex gap-2">
              <Button
                size="sm"
                variant="primary"
                className="flex-1"
                onClick={() => setEndOpen(true)}
              >
                {t('去结算', 'Wrap up')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="flex-1"
                onClick={() => (format === 'rotation' ? appendSchedule(4) : extendLimit())}
              >
                {format === 'rotation' ? t('再排 4 场', 'Add 4 more') : t('再加一点', 'Extend')}
              </Button>
            </div>
          </div>
        )}

        {notice && (
          <div className="rounded-xl border border-warning-600/30 bg-warning-50 px-3.5 py-2.5 text-sm text-warning-600">
            {notice}
          </div>
        )}

        {/*
          有人在等你放行。
          摆在看板靠上的位置，因为这件事是「别人在等我」——
          压到最底下的话，开局的人整晚在排场记分，根本不会翻到那里，
          而申请的人就一直在那儿等着，最后以为这个功能是坏的。
        */}
        {iAmHost && pending.length > 0 && (
          <div className="border-brand-500 bg-brand-100 rounded-card border p-4">
            <p className="text-brand-600 font-semibold">
              {t(`${pending.length} 个人想加进来`, `${pending.length} want to join`)}
            </p>
            <div className="mt-3 space-y-2">
              {pending.map((p) => (
                <div
                  key={p.id}
                  className="border-line bg-surface flex items-center gap-2.5 rounded-xl border px-3 py-2"
                >
                  <Avatar name={p.name} avatar={avatarsById.get(p.id)} playerId={p.id} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium">{p.name}</span>
                      {progressById.get(p.id) && (
                        <span className="shrink-0">
                          <RankChip level={progressById.get(p.id)!.level} />
                        </span>
                      )}
                    </span>
                    {/*
                      放不放行是看「他打得怎么样、跟我们合不合得来」——
                      光一个名字答不了这个问题，所以段位和场数要摆出来，
                      点名字还能进他的战绩页细看。
                    */}
                    <button
                      className="text-brand-600 block text-caption"
                      onClick={() => push({ name: 'profile', playerId: p.id })}
                    >
                      {t(
                        `打过 ${(progressById.get(p.id)?.wins ?? 0) + (progressById.get(p.id)?.losses ?? 0)} 场 · 看战绩 ›`,
                        `${(progressById.get(p.id)?.wins ?? 0) + (progressById.get(p.id)?.losses ?? 0)} played · see record ›`,
                      )}
                    </button>
                  </span>
                  <Button
                    size="sm"
                    className="shrink-0"
                    onClick={() => {
                      rejectJoin(session.id, p.id)
                      setNotice(null)
                    }}
                  >
                    {t('不了', 'No')}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    className="shrink-0"
                    onClick={() => {
                      /*
                       * 批准会重新判一次人满和「他在不在别的局里」——
                       * 队列里的人可能排了半小时，这中间情况变了。
                       * 变了就得说出来，不然按钮按下去毫无反应。
                       */
                      const r = approveJoin(session.id, p.id)
                      if (r === 'full') {
                        setNotice(
                          t(
                            '人已经满了 —— 要放他进来先把上限调大，或者请一个人出去。',
                            'It is full — raise the limit or remove someone first.',
                          ),
                        )
                      } else if (r === 'busy') {
                        setNotice(
                          t(
                            `${p.name} 等的时候进了别的球局，现在放不进来。`,
                            `${p.name} joined another session while waiting.`,
                          ),
                        )
                      } else {
                        setNotice(null)
                      }
                    }}
                  >
                    {t('通过', 'Let in')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 友谊赛的实时总比分：打的时候两边最想知道的就是现在几比几 */}
        {session.friendly && (
          <div className="flex items-center justify-center gap-4 rounded-xl border border-line bg-surface px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-right text-sm text-ink-700">
              {session.friendly.homeName}
            </span>
            <span className="tnum shrink-0 text-2xl font-bold">
              <span className={clubScore.home >= clubScore.away ? 'text-brand-600' : ''}>
                {clubScore.home}
              </span>
              <span className="mx-1.5 text-ink-500">:</span>
              <span className={clubScore.away >= clubScore.home ? 'text-brand-600' : ''}>
                {clubScore.away}
              </span>
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-ink-700">
              {session.friendly.awayName}
            </span>
          </div>
        )}

        <ProgressStrip progress={progress} />

        <div className="space-y-3">
          {courts.map((i) => (
            <CourtCard
              key={i}
              index={i}
              match={onCourt.get(i)}
              session={session}
              names={names}
              avatars={avatarsById}
              holder={format === 'king' ? courtHolder(matches, i) : null}
              arranging={waiting.length < (type === 'singles' ? 2 : 4) && queued.length === 0}
              fullyBooked={fullyBooked}
              onScore={() => push({ name: 'score', matchId: onCourt.get(i)!.id })}
              onArrange={() => arrange(i)}
              onManage={() => setManaging(onCourt.get(i)!)}
            />
          ))}
        </div>

        <SectionTitle
          right={
            format === 'rotation' ? (
              <button className="text-xs text-brand-600" onClick={regenerateSchedule}>
                {t('按现在的人重排', 'Rebuild for who is here')}
              </button>
            ) : format === 'king' ? null : (
              <button
                className="text-xs text-brand-600 disabled:text-ink-500"
                onClick={() => arrange('queue')}
              >
                {t('+ 预排一场', '+ Queue one')}
              </button>
            )
          }
        >
          {format === 'rotation'
            ? t(`赛程（还剩 ${queued.length} 场）`, `Schedule (${queued.length} left)`)
            : t('排队中', 'Up next')}
        </SectionTitle>

        {queued.length === 0 ? (
          <p className="text-sm text-ink-500">
            {format === 'rotation'
              ? t('赛程都打完了。可以「再排 4 场」加时，或者去结算。', 'The schedule is done. Add 4 more, or wrap up.')
              : format === 'king'
                ? t('下一场由这一场谁赢决定，打完记分自动排上，不用预排。', 'The next match depends on who wins this one — it gets arranged automatically.')
                : t('没有预排的比赛。场地空出来时点「排下一场」即可，也可以先预排让大家知道下一场是谁。', 'Nothing queued. Tap “Set up next” when a court frees up, or queue one now so everyone knows who is on.')}
          </p>
        ) : (
          <div className="space-y-2">
            {(format === 'rotation' && !showAllSchedule
              ? queued.slice(0, 3)
              : queued
            ).map((m, idx) => (
              <Card key={m.id}>
                <div className="mb-2 flex items-center justify-between">
                  <Pill>{t(`下一场 ${idx + 1}`, `Next ${idx + 1}`)}</Pill>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => reshuffle(m)}>
                      {t('重排', 'Reshuffle')}
                    </Button>
                    {/* 轮转赛删掉单场会打乱整份赛程，改用「按现在的人重排」 */}
                    {format !== 'rotation' && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => deleteMatch(m.id)}
                      >
                        {t('取消', 'Cancel')}
                      </Button>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <TeamLine ids={m.teamA} names={names} tone="teamA" />
                  <TeamLine ids={m.teamB} names={names} tone="teamB" />
                </div>
                {/*
                  凭什么是这四个人。规格 §D 要求配对结果可解释 ——
                  写不出理由的自动配对，人只会绕过它自己点。
                */}
                <p className="text-ink-500 mt-2 text-caption">
                  {notesFor(m).join(' · ')}
                </p>
              </Card>
            ))}
            {format === 'rotation' && queued.length > 3 && (
              <button
                onClick={() => setShowAllSchedule((v) => !v)}
                className="w-full py-2 text-center text-sm text-brand-600"
              >
                {showAllSchedule
                  ? t('收起', 'Collapse')
                  : t(`查看全部赛程（还剩 ${queued.length} 场）`, `Show the whole schedule (${queued.length} left)`)}
              </button>
            )}
          </div>
        )}

        {/*
          规格 §D：配对设置收进底部 Sheet，不再占着主页面一整块。
          但入口留在等待区上面 —— 这里正是「下一场谁跟谁」发生的地方，
          觉得排得不对的人第一眼就该看得见它。
        */}
        <SectionTitle
          right={
            <div className="flex items-center gap-3">
              <button className="text-brand-600 text-caption" onClick={() => setPairOpen(true)}>
                {t('配对设置', 'Pairing')}
              </button>
              {/*
                「谁能进」这一组设置（上限 + 要不要我点头）归开局的人，
                而且要一直点得到。原来它只在人满的时候才有入口 ——
                于是「我想改成要我审批」这件事，只有在已经满了的时候
                才做得到，而那正是最不需要它的时候。
              */}
              {iAmHost && (
                <button
                  className={cx('text-caption', full ? 'text-warning-600' : 'text-brand-600')}
                  onClick={() => setCapOpen(true)}
                >
                  {full
                    ? t(`已满 ${session.playerIds.length}/${session.maxPlayers}`, `Full ${session.playerIds.length}/${session.maxPlayers}`)
                    : t('谁能进', 'Who can join')}
                </button>
              )}
              {!iAmHost && full && (
                <span className="text-warning-600 text-caption">
                  {t(`已满 ${session.playerIds.length}/${session.maxPlayers}`, `Full ${session.playerIds.length}/${session.maxPlayers}`)}
                </span>
              )}
              {!full && (
                <button className="text-brand-600 text-caption" onClick={() => setAdding(true)}>
                  {t('+ 加人', '+ Add')}
                </button>
              )}
            </div>
          }
        >
          {format === 'king'
            ? t(`排队顺序（${waiting.length} 人）`, `Queue (${waiting.length})`)
            : t(`谁该上场（等待 ${waiting.length} 人）`, `Who is up (${waiting.length} waiting)`)}
        </SectionTitle>

        {format === 'king' && (
          <p className="text-sm text-ink-500">
            {t('队头两人下一场上。赢的留场', 'The top two are up next. Winners stay on')}
            {(session.kingStreakCap ?? 0) > 0
              ? t(`，连赢 ${session.kingStreakCap} 场强制下场休息`, `, but must sit out after ${session.kingStreakCap} straight wins`)
              : t('，赢到底', ' until they lose')}
            。
          </p>
        )}

        {format !== 'rotation' && (
          <div>
            <p className="mb-1.5 text-xs text-ink-500">{t('下一场排什么', 'What to arrange next')}</p>
            <Segmented
              value={type}
              onChange={(v) => setNextType(v)}
              options={[
                { value: 'doubles', label: t('双打', 'Doubles') },
                { value: 'singles', label: t('单打', 'Singles') },
                { value: 'mixed', label: t('混双', 'Mixed') },
              ]}
            />
          </div>
        )}

        <div className="space-y-2">
          {waiting.map((l, idx) => {
            const p = names.get(l.playerId)!
            const must = mustInclude.includes(l.playerId)
            return (
              <button
                key={l.playerId}
                onClick={() => setPickingRest(p)}
                className={cx(
                  'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left',
                  must
                    ? 'border-brand-500 bg-brand-100'
                    : 'border-line bg-surface active:bg-fill',
                )}
              >
                <span className="tnum w-5 shrink-0 text-center text-sm text-ink-500">
                  {idx + 1}
                </span>
                <Avatar name={p.name} avatar={avatarsById.get(p.id)} playerId={p.id} />
                <span className="min-w-0 flex-1">
                  {/*
                    名字后面跟段位和 MMR：等着上场的时候，大家最想知道的
                    就是「下一场会碰到谁、水平差多少」。名字和头像答不了
                    这个问题，得把实力摆出来。
                  */}
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{p.name}</span>
                    {/* 名字长的时候该被截断的是名字，不是徽章 —— 徽章不许压缩 */}
                    {progressById.get(p.id) && (
                      <span className="shrink-0">
                        <RankChip level={progressById.get(p.id)!.level} />
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-ink-500">
                    {progressById.get(p.id) &&
                      t(`Points ${progressById.get(p.id)!.mmr} · `, `Points ${progressById.get(p.id)!.mmr} · `)}
                    {t(`已打 ${l.games} 场`, `${l.games} played`)}
                    {l.restRounds > 0 && t(` · 休息 ${l.restRounds} 轮`, ` · rested ${l.restRounds}`)}
                  </span>
                </span>
                {must && <Pill tone="brand">{t('下一场必上', 'On next')}</Pill>}
              </button>
            )
          })}

          {/* 场上的人也列出来，才看得出「谁一直在打、谁一直没轮到」 */}
          {onCourtLoads.map((l) => {
            const p = names.get(l.playerId)
            if (!p) return null
            return (
              <div
                key={l.playerId}
                className="flex w-full items-center gap-3 rounded-xl border border-line bg-fill/60 px-3 py-2.5 opacity-60"
              >
                <span className="w-5 shrink-0" />
                <Avatar name={p.name} avatar={avatarsById.get(p.id)} playerId={p.id} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="text-xs text-ink-500">{t(`已打 ${l.games} 场`, `${l.games} played`)}</span>
                </span>
                <Pill>{t('场上', 'Playing')}</Pill>
              </div>
            )
          })}

          {restingIds.length > 0 && (
            <div className="pt-1">
              <p className="mb-2 text-xs text-ink-500">{t('休息中（不参与排场）', 'Sitting out (not arranged)')}</p>
              <div className="flex flex-wrap gap-2">
                {restingIds.map((id) => (
                  <button
                    key={id}
                    onClick={() => toggleResting(id)}
                    className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1.5 text-sm text-ink-700"
                  >
                    <Avatar
                    name={names.get(id)?.name ?? '?'}
                    avatar={avatarsById.get(id)}
                    playerId={id}
                    size="sm"
                  />
                    {names.get(id)?.name}
                    <span className="text-ink-500">↩</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {waiting.length === 0 && onCourtLoads.length === 0 && restingIds.length === 0 && (
            <p className="text-sm text-ink-500">{t('这一局还没有人。', 'Nobody in this session yet.')}</p>
          )}
        
          {/*
            自己退出。

            加得进来就得退得出去 —— 临时来不了是常事，而原来加进来之后
            界面上根本没有退出这回事，人只能留在名单里占着位置（球局限了
            人数的话，那个位置别人还进不来）。

            打过球的人退不掉：那几场比赛还挂着他，退了排行榜和结算都对不上。
            所以按下去要说清楚为什么，不能默默没反应。
          */}
          {meId && session.playerIds.includes(meId) && (
            <div className="pt-2">
              <button
                className="text-danger-600 text-caption"
                onClick={() => {
                  if (!leaveSession(session.id, meId)) {
                    setLeaveNote(
                      t(
                        '你已经打过球了，退不掉 —— 那几场比赛还挂在你名下。',
                        'You have already played — those matches are recorded under your name.',
                      ),
                    )
                  }
                }}
              >
                {t('我今天来不了，退出这个球局', 'I cannot make it — leave this session')}
              </button>
              {leaveNote && <p className="text-ink-500 mt-1 text-caption">{leaveNote}</p>}
            </div>
          )}
        </div>

        {/*
          打完的场次。
          原来这里什么都不显示，比分一旦按了结束就再也回不去 ——
          而按错「结束」是最常发生的事，尤其是没人盯着手机的那几场。
        */}
        {finished.length > 0 && (
          <>
            <SectionTitle>{t(`已打完（${finished.length} 场）`, `Finished (${finished.length})`)}</SectionTitle>
            <div className="space-y-2">
              {[...finished]
                .sort((a, b) => b.seq - a.seq)
                .slice(0, showAllFinished ? undefined : 3)
                .map((m) => (
                  <FinishedRow
                    key={m.id}
                    match={m}
                    names={names}
                    onReopen={() => reopenMatch(m)}
                    onAccept={(by) => {
                      const patch = applyDispute(m, by)
                      if (patch) updateMatch(m.id, patch)
                    }}
                    isAdmin={isAdmin}
                    onVoid={() => setVoiding(m)}
                    onUnvoid={() => updateMatch(m.id, UNVOID)}
                  />
                ))}
              {finished.length > 3 && (
                <button
                  className="w-full py-1 text-xs text-brand-600"
                  onClick={() => setShowAllFinished((v) => !v)}
                >
                  {showAllFinished ? t('收起', 'Collapse') : t(`展开全部 ${finished.length} 场`, `Show all ${finished.length}`)}
                </button>
              )}
            </div>
          </>
        )}
      </Body>

      <BottomBar>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            className="flex-1"
            onClick={() => push({ name: 'leaderboard', sessionId: session.id })}
          >
            {t('今晚排名', 'Tonight’s ranking')}
          </Button>
          <Button
            variant="primary"
            className="flex-1"
            onClick={() => arrange('auto')}
          >
            {courts.some((i) => !onCourt.has(i)) ? t('排下一场', 'Set up next') : t('预排下一场', 'Queue next')}
          </Button>
        </div>
      </BottomBar>

      {/* 调整某一场 */}
      <Sheet
        open={Boolean(managing)}
        onClose={() => setManaging(null)}
        title={t('调整这一场', 'Adjust this match')}
      >
        {managing && (
          <div className="space-y-3">
            <p className="text-sm text-ink-700">
              {t(
                '点某个球员可以换人，换人或重排都会把比分清零。打得最多的那个标出来了，换他下去最公平。',
                'Tap a player to swap them out. Swapping or reshuffling clears the score. Whoever has played most is marked — taking them off is the fairest.',
              )}
            </p>
            <div className="space-y-2">
              {(() => {
                const ids = [...managing.teamA, ...managing.teamB]
                // 场上打得最多的那个：手动换人时最该被换下去的
                const most = Math.max(
                  ...ids.map((id) => loadById.get(id)?.games ?? 0),
                )
                return ids.map((id) => {
                  const games = loadById.get(id)?.games ?? 0
                  return (
                    <button
                      key={id}
                      onClick={() => setSwapping({ match: managing, playerId: id })}
                      className={cx(
                        'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left active:bg-fill',
                        games === most && most > 0
                          ? 'border-warning-600/40 bg-warning-50'
                          : 'border-line bg-surface',
                      )}
                    >
                      <Avatar
                        name={names.get(id)?.name ?? '?'}
                        avatar={avatarsById.get(id)}
                        playerId={id}
                        size="sm"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{names.get(id)?.name}</span>
                        <span className="text-xs text-ink-500">{t(`已打 ${games} 场`, `${games} played`)}</span>
                      </span>
                      {games === most && most > 0 && (
                        <span className="shrink-0 text-xs text-warning-600">{t('打得最多', 'Most played')}</span>
                      )}
                      <span className="shrink-0 text-xs text-ink-500">{t('换人 ›', 'Swap ›')}</span>
                    </button>
                  )
                })
              })()}
            </div>
            <Button block variant="ghost" onClick={() => reshuffle(managing)}>
              {t('整场重排', 'Reshuffle all four')}
            </Button>
            <Button
              block
              variant="danger"
              onClick={() => {
                deleteMatch(managing.id)
                setManaging(null)
              }}
            >
              {t('取消这一场', 'Cancel this match')}
            </Button>
          </div>
        )}
      </Sheet>

      {/* 中途加人 */}
      {/*
        人数上限随时改得动：有人临时不来就调小，多订一片场就调大。
        不做成只有开局的人能改 —— 到了球馆现场，谁手边有手机谁就该能调，
        为这个加一层权限只会在最忙的时候挡住人。
      */}
      {/*
        标题是「这一场的设置」，而外面那个按钮写的是「谁能进」。

        两个不一样是故意的：人是**为了改人数或者审批**才点进来的，
        按钮上写别的没人找得到；可这张纸里现在还装着「谁看得见」，
        拿其中一个问题去当另一个问题的标题，比不一致更糟。
      */}
      <Sheet open={capOpen} onClose={() => setCapOpen(false)} title={t('这一场的设置', 'Session settings')}>
        <div className="space-y-4">
          <p className="text-label font-medium">{t('谁能进', 'Who can join')}</p>
          {/*
            要不要我点头。开局之后随时改得动 ——
            人一多起来才想起要挑人，是很常见的。

            从「要审批」改回「不用审批」时，队列里等着的人不会自动进来：
            他们是在「要审批」的规矩下递的申请，规矩变了不代表他们就被
            批准了。得开局的人自己一个一个放行，或者他们重新点一次加入。
          */}
          <Toggle
            checked={session.approval === true}
            onChange={(v) => updateSession(sessionId, { approval: v || undefined })}
            label={t('要我通过才能加入', 'I approve each person')}
          />
          <p className="text-ink-500 text-caption">
            {session.approval
              ? t(
                  '别人点了「申请加入」之后进一个队列，在这一屏上面等你放行。',
                  'Requests land in a queue at the top of this board for you to let in.',
                )
              : t(
                  '现在是谁点加入谁就进来。',
                  'Right now anyone who taps join is in.',
                )}
            {(session.pendingIds?.length ?? 0) > 0 &&
              t(
                ` 还有 ${session.pendingIds!.length} 个人在队列里等着 —— 关掉这个开关他们也不会自动进来，还是要你放行。`,
                ` ${session.pendingIds!.length} still waiting in the queue — turning this off does not let them in automatically.`,
              )}
          </p>

          <div className="border-line border-t pt-4">
            <p className="mb-2 text-label">{t('人数上限', 'Player limit')}</p>
          </div>
          <div className="flex items-center gap-3">
            <Stepper
              value={session.maxPlayers ?? 0}
              onChange={(v) =>
                updateSession(sessionId, { maxPlayers: v > 0 ? v : undefined })
              }
              min={0}
              max={40}
            />
            <span className="text-ink-500 text-label">
              {session.maxPlayers
                ? t(`现在 ${session.playerIds.length}/${session.maxPlayers} 人`, `${session.playerIds.length}/${session.maxPlayers} now`)
                : t('不限', 'No limit')}
            </span>
          </div>
          <p className="text-ink-500 text-caption">
            {t(
              '满了之后别人就加不进来了。调到 0 就是不限。已经在里面的人不会被踢出去 —— 上限调小只是不再放新人进来。',
              'Nobody can join once it is full. Set it to 0 for no limit. Lowering it never removes anyone already in — it just stops new people joining.',
            )}
          </p>

          {/* ---------------------------------------------------------- *
            谁看得见（030）。

            开局那一屏也有这个开关，但那时候人多半还没想好 ——
            「要不要让陌生人看到」是**开起来之后**才会冒出来的问题
            （来了几个不认识的，或者反过来：没人来，想多叫几个）。
            所以这儿必须也能改，而且改了要立刻算数。

            摆在「谁能进」下面，和开局那一屏一个顺序：先决定谁进得来，
            再决定谁看得见。
          * ---------------------------------------------------------- */}
          <div className="border-line border-t pt-4">
            <p className="mb-2 text-label font-medium">{t('谁看得见', 'Who can see it')}</p>
          </div>
          <Toggle
            checked={session.private === true}
            onChange={(v) => updateSession(sessionId, { private: v || undefined })}
            label={t('私人局，不公开', 'Private — keep it off the board')}
          />
          <p className="text-ink-500 text-caption">
            {session.private
              ? t(
                  '只有这个球群里的人看得到。别人在「公开」那一栏翻不到它。',
                  'Only people in this club can see it. It does not show up under “Open”.',
                )
              : t(
                  '装了 App 的人都能在「公开」那一栏看到这一场：球馆、时间、还差几个、你的名字。比分和名单不会出去。',
                  'Anyone with the app sees it under “Open”: venue, time, spots left, your name. Scores and the player list never leave the club.',
                )}
          </p>
          {/*
            这两句说的是**改了之后会怎样**，而且第二句是真正要紧的那一句。

            公开一场局 = 把这个球群的邀请码给了看得到它的人（030 里
            那一行上带着码，不然「我要来」点不动）。所以「收回来」只
            收得回那张卡片，收不回已经看到的人 —— 说成「改私人就没事了」
            是在留后路，而人是按字面意思信的。
          */}
          <p className="text-ink-500 text-caption">
            {session.private
              ? t(
                  '关掉这个开关，大概几秒之后它就出现在公开列表上。',
                  'Turn this off and it appears on the open board within a few seconds.',
                )
              : t(
                  '打开这个开关，大概几秒之后它就从公开列表上撤下来 —— 但之前看到过的人已经拿到了进群的码，撤回不会把他们请出去。',
                  'Turn this on and it comes off the board within a few seconds — but anyone who already saw it has the club code, and taking it down does not remove them.',
                )}
          </p>

          <Button block variant="soft" onClick={() => setCapOpen(false)}>
            {t('好了', 'Done')}
          </Button>
        </div>
      </Sheet>

      <Sheet open={pairOpen} onClose={() => setPairOpen(false)} title={t('怎么配对', 'Pairing')}>
        <Segmented
          value={pairingMode}
          onChange={(m: PairingMode) => updateSession(sessionId, { pairingMode: m })}
          options={(Object.keys(PAIRING_MODE_LABELS) as PairingMode[]).map((m) => ({
            value: m,
            label: t(...PAIRING_MODE_LABELS[m]),
          }))}
        />
        <p className="text-ink-500 mt-2 text-label">
          {t(
            `${t(...PAIRING_MODE_HINTS[pairingMode])}。已排好的场不动，之后排的按新口径来。`,
            `${t(...PAIRING_MODE_HINTS[pairingMode])}. Matches already arranged stay as they are; later ones use the new rule.`,
          )}
        </p>
        <Button block variant="soft" className="mt-4" onClick={() => setPairOpen(false)}>
          {t('知道了', 'Got it')}
        </Button>
      </Sheet>

      {/*
        中途加人：没装 App 的客人谁都能加；球群里有账号的人只有
        开局的人能直接拉进来（不用对方同意、不走审批），见 AddGuest。
      */}
      <AddGuest
        open={adding}
        onClose={() => setAdding(false)}
        exclude={[...attendingIds]}
        members={iAmHost}
        sessionId={sessionId}
        onPick={(id) => {
          const p = players.find((x) => x.id === id)
          if (!p?.ownerId) return addToSession(id)
          const r = hostAdd(sessionId, id)
          if (r === 'joined') void notifyAddedToSession(sessionId, [id])
          setNotice(
            r === 'joined'
              ? t(`已经把 ${p.name} 加进来了，会通知他`, `${p.name} is in — they’ll get a notification`)
              : r === 'busy'
                ? t(`${p.name} 正在别的球局里，要他先退出那一场`, `${p.name} is in another session — they need to leave it first`)
                : t('人满了，加不进来', 'The session is full'),
          )
          if (r === 'full') setAdding(false)
        }}
      />

      {/* 换人：从等待区挑一个 */}
      <Sheet open={Boolean(swapping)} onClose={() => setSwapping(null)} title={t('换成谁', 'Swap in who')}>
        {swapping && (
          <div className="space-y-2">
            {waiting.length === 0 ? (
              <p className="text-sm text-ink-500">{t('等待区没人了。', 'Nobody is waiting.')}</p>
            ) : (
              <>
                {/*
                  手动换人不走公平轮转 —— 自动排场那条硬约束（场数最少的必须上）
                  在这里一点都不管用，全凭你点谁。所以把「该轮到谁」直接标出来，
                  不然谁被晾着只能自己数。列表本来就按该上场的顺序排。
                */}
                <p className="text-sm text-ink-700">
                  {t('按「该轮到谁」排的，最上面的等最久、打得最少。', 'Sorted by who is due — the top one has waited longest and played least.')}
                </p>
                {waiting.map((l) => (
                  <button
                    key={l.playerId}
                    onClick={() => swapPlayer(swapping.match, swapping.playerId, l.playerId)}
                    className={cx(
                      'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left active:bg-fill',
                      l.games === waiting[0].games
                        ? 'border-brand-500 bg-brand-100'
                        : 'border-line bg-surface',
                    )}
                  >
                    <Avatar
                      name={names.get(l.playerId)?.name ?? '?'}
                      avatar={avatarsById.get(l.playerId)}
                      playerId={l.playerId}
                      size="sm"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{names.get(l.playerId)?.name}</span>
                      <span className="text-xs text-ink-500">
                        {t(`已打 ${l.games} 场`, `${l.games} played`)}
                        {l.restRounds > 0 && t(` · 休息 ${l.restRounds} 轮`, ` · rested ${l.restRounds}`)}
                      </span>
                    </span>
                    {l.games === waiting[0].games && <Pill tone="brand">{t('该轮到', 'Due')}</Pill>}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </Sheet>

      {/* 等待区球员操作 */}
      <Sheet
        open={Boolean(pickingRest)}
        onClose={() => setPickingRest(null)}
        title={pickingRest?.name ?? ''}
      >
        {pickingRest && (
          <div className="space-y-2">
            <Button
              block
              variant={mustInclude.includes(pickingRest.id) ? 'primary' : 'ghost'}
              onClick={() => toggleMustInclude(pickingRest.id)}
            >
              {mustInclude.includes(pickingRest.id)
                ? t('取消「下一场必上」', 'Remove “on next”')
                : t('下一场必上', 'Put them on next')}
            </Button>
            <Button block variant="ghost" onClick={() => toggleResting(pickingRest.id)}>
              {t('先休息，不参与排场', 'Sit out for now')}
            </Button>
            <Button
              block
              variant="ghost"
              onClick={() => {
                const id = pickingRest.id
                setPickingRest(null)
                push({ name: 'profile', playerId: id })
              }}
            >
              {t('看他的战绩', 'See their record')}
            </Button>

            {/*
              把人请出去。只有开局的人看得到，而且只在他还没打过球的时候。
              打过了就踢不掉 —— 他那几场比赛还在，人从名单上没了，
              排行榜和 AA 分账就会挂着一个不存在的人。
              这时候能做的是「先休息」，那一条上面已经有了。
            */}
            {iAmHost && pickingRest.id !== session.createdBy && (
              kickable(pickingRest.id) ? (
                <Button
                  block
                  variant="dangerSoft"
                  onClick={() => {
                    const id = pickingRest.id
                    if (!kickPlayer(session.id, id)) return
                    setPickingRest(null)
                    setNotice(
                      t(`${pickingRest.name} 被移出这一场了`, `${pickingRest.name} was removed`),
                    )
                  }}
                >
                  {t('把他移出这一场', 'Remove from this session')}
                </Button>
              ) : (
                <p className="text-ink-500 px-1 text-caption">
                  {t(
                    '他已经打过球了，移不出去 —— 那几场比赛还挂在他名下。要他别再上场就按上面的「先休息」。',
                    'They have already played, so they cannot be removed — those matches are theirs. Use “sit out” above to keep them off court.',
                  )}
                </p>
              )
            )}
          </div>
        )}
      </Sheet>

      {/* 结束球局 */}
      <Sheet open={endOpen} onClose={() => setEndOpen(false)} title={t('结束今晚球局', 'End this session')}>
        <p className="text-sm text-ink-700">
          {t('结束后会算出今晚排名、MVP 和 AA 费用。', 'Ending works out tonight’s ranking, MVP and the split of costs.')}
          {live.length > 0 && (
            <span className="mt-2 block text-warning-600">
              {t(`还有 ${live.length} 场在打，结束后这些比分不会计入排名。`, `${live.length} matches are still running — their scores will not count once you end.`)}
            </span>
          )}
        </p>
        <div className="mt-4 space-y-2">
          <Button
            block
            variant="primary"
            onClick={() => {
              endSession(session.id)
              setEndOpen(false)
              replace({ name: 'summary', sessionId: session.id })
            }}
          >
            {t('结束并结算', 'End and settle')}
          </Button>
          <Button block variant="ghost" onClick={() => setEndOpen(false)}>
            {t('继续打', 'Keep playing')}
          </Button>
        </div>
      </Sheet>

      {/* ------------------------------------------------------------ *
        作废之前问一句。

        不是走流程 —— 按下去的那一刻，**四个人的 MMR、段位、金币、
        胜率同时变**，而他们谁也没在这块屏幕前面。一个能悄悄改四个人
        历史的动作，值得多一次点击。
      * ------------------------------------------------------------ */}
      <Sheet
        open={Boolean(voiding)}
        onClose={() => setVoiding(null)}
        title={t('作废这一场', 'Void this match')}
      >
        {voiding && (
          <div className="space-y-4">
            <div className="border-line bg-fill rounded-card border p-3.5">
              <p className="tnum text-label font-medium">
                #{voiding.seq}{' '}
                {voiding.teamA.map((id) => names.get(id)?.name ?? '?').join(' / ')}
                {' '}
                {voiding.games.map((g) => `${g.a}-${g.b}`).join(' ')}
                {' '}
                {voiding.teamB.map((id) => names.get(id)?.name ?? '?').join(' / ')}
              </p>
              {(voiding.disputes ?? []).map((d) => (
                <p key={d.by} className="text-ink-500 mt-1 text-caption">
                  {t(
                    `${names.get(d.by)?.name ?? '?'} 说应该是 ${scoreText(d.games)}`,
                    `${names.get(d.by)?.name ?? '?'} says it was ${scoreText(d.games)}`,
                  )}
                </p>
              ))}
            </div>

            <p className="text-ink-700 text-label">
              {t(
                '作废之后这一场谁的战绩里都不算 —— 场上四个人的积分、段位、金币、胜率都会当场跟着变。这一场还留在记录里，划掉、写明为什么。',
                'Once void, this match counts for nobody — the points, rank, coins and win rate of all four players change immediately. The match stays in the history, struck through, with the reason shown.',
              )}
            </p>
            {/*
              先劝一句再给按钮。作废是最后一步，不是第一步 ——
              绝大多数争议本来就是手滑多点了一分，采纳对方报的那个数
              就完了，而那条路不动任何人的历史。
            */}
            <p className="text-ink-500 text-caption">
              {t(
                '先试试上面那个「改成 …」—— 多半的争议就是手滑多点了一分，采纳对方报的数就完了。谈不拢才用这一下。',
                'Try “Change it to …” first — most disputes are a mis-tap, and adopting the other side’s score settles it without touching anyone’s history.',
              )}
            </p>

            <div className="space-y-2">
              <Button
                block
                variant="dangerSoft"
                onClick={() => {
                  /*
                   * 记是谁作废的。没登录时记空的 —— 这种情形进不来
                   * （isAdmin 一定要有账号），但不为一个不可能的分支
                   * 去抛错。
                   */
                  updateMatch(voiding.id, withVoid(meUid ?? ''))
                  setVoiding(null)
                  setNotice(t('这一场作废了', 'That match is now void'))
                }}
              >
                {t('确定作废', 'Void it')}
              </Button>
              <Button block variant="ghost" onClick={() => setVoiding(null)}>
                {t('先不', 'Not now')}
              </Button>
            </div>
          </div>
        )}
      </Sheet>
    </Screen>
  )
}

/**
 * 「你还没在这场里，要加入吗」。
 *
 * 只在三个条件都成立时出现：球局还在进行、你有球员身份、你不在名单上。
 * 少一个都不该出现 —— 已经在场上的人看到一个「加入」按钮，
 * 只会怀疑自己是不是掉出去了。
 */
function JoinBar({ session }: { session: Session }) {
  const t = useT()
  const meId = useApp((s) => s.meId)
  const joinSession = useApp((s) => s.joinSession)
  const [note, setNote] = useState<string | null>(null)

  const inIt = meId ? session.playerIds.includes(meId) : false
  if (session.status !== 'active' || !meId || inIt) return null

  const full = isFull(session)
  const waiting = session.pendingIds?.includes(meId) ?? false

  /* 已经在排队了，这一块就只报告状态，不再给按钮 */
  if (waiting) {
    return (
      <div className="border-warning-600/30 bg-warning-50 rounded-card border px-4 py-3.5">
        <p className="text-warning-600 font-semibold">
          {t('等开局的人通过', 'Waiting for the host')}
        </p>
        <p className="text-ink-700 mt-0.5 text-label">
          {t(
            '申请已经递上去了。通过之前你不会被排上场 —— 这一屏你看得到，只是还没算你的人。',
            'Your request is in. Until it is approved you are not in the rotation — you can watch this board, but you are not counted.',
          )}
        </p>
      </div>
    )
  }

  return (
    <div className="border-brand-500 bg-brand-100 rounded-card border px-4 py-3.5">
      <p className="text-brand-600 font-semibold">
        {t('你还没在这场球局里', 'You are not in this session yet')}
      </p>
      <p className="text-ink-700 mt-0.5 text-label">
        {full
          ? t('人数已经满了 —— 问一下开局的人还能不能加。', 'It is full — ask whoever started it.')
          : session.approval
            ? t(
                '这一场要开局的人点头才进得来。申请递上去，等他通过。',
                'This session needs the host’s approval. Send a request and wait.',
              )
            : t('加进来就会自动排到你上场。', 'Join and you get put into the rotation.')}
      </p>
      {note && <p className="text-danger-600 mt-1 text-label">{note}</p>}
      {!full && (
        <div className="mt-3">
          <Button
            block
            variant="primary"
            onClick={() => {
              /*
               * 四种结果各说各的。原来这里判的是 joinSession 的 boolean，
               * 一句「加不进去 —— 可能是人满了，也可能是你还在别的局里」
               * 把两件毫不相干的事糊在一起，人读完还是不知道该干什么。
               */
              const r = joinSession(session.id, meId)
              if (r === 'busy') {
                setNote(
                  t(
                    '你还在另一场球局里 —— 先把那一场结束或者退出。',
                    'You are still in another session — end or leave that one first.',
                  ),
                )
              } else if (r === 'full') {
                setNote(t('人数已经满了。', 'It is full.'))
              } else {
                setNote(null)
              }
            }}
          >
            {session.approval
              ? t('申请加入', 'Request to join')
              : t('加入这场球局', 'Join this session')}
          </Button>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ *
 * 加注等确认
 *
 * 有人在某一场里按了加注，场上其余每个人都要在自己手机上点一次头。
 * 这一条摆在看板最上面，因为那一场在等着他 —— 不点，球开不了。
 *
 * 为什么不能由拿着记分手机的那个人代点：加注翻的是四个人的分和钱，
 * 输的那边要扣双倍 MMR、还要扣金币。那不是一个人能替另外三个人决定的事。
 *
 * 「他自己手机」这层有多硬要说清楚：meId 是「我在这个群里是哪个球员」，
 * 存在本机，不是密码学意义的身份 —— 换句话说这挡的是「顺手替别人点了」，
 * 挡不住「存心冒充」。要真挡住得等账号和球员绑死。
 * ------------------------------------------------------------------ */
function StakeBar({ session }: { session: Session }) {
  const t = useT()
  const meId = useApp((s) => s.meId)
  const matches = useApp((s) => s.matches)
  const players = useApp((s) => s.players)
  const updateMatch = useApp((s) => s.updateMatch)

  const names = useMemo(
    () => rosterForSession(players, session),
    [players, session],
  )
  const nameOf = (id: string) => names.get(id)?.name ?? '?'

  /* 等我点头的那些场次。同时有两场在等是可能的，都列出来 */
  const waiting = matches.filter(
    (m) =>
      m.sessionId === session.id &&
      m.status !== 'done' &&
      m.staked === true &&
      stakePending(m).includes(meId ?? ''),
  )
  if (!meId || waiting.length === 0) return null

  return (
    <>
      {waiting.map((m) => (
        <div
          key={m.id}
          className="border-brand-500 bg-brand-100 rounded-card border px-4 py-3.5"
        >
          <p className="text-brand-600 font-semibold">
            {t(
              `${m.stakeBy ? nameOf(m.stakeBy) : '有人'} 要这一场加注`,
              `${m.stakeBy ? nameOf(m.stakeBy) : 'Someone'} wants to stake this match`,
            )}
          </p>
          <p className="text-ink-700 mt-0.5 text-label">
            {[...m.teamA].map(nameOf).join(' / ')}
            {' vs '}
            {[...m.teamB].map(nameOf).join(' / ')}
          </p>
          <p className="text-ink-700 mt-1.5 text-label">
            {t(
              `赢了积分和金币都双倍；输了扣 ${LOSS_POINTS * STAKE_MULTIPLIER} 分、${STAKE_COIN_LOSS} 金币。`,
              `Winners take double points and coins; losers drop ${LOSS_POINTS * STAKE_MULTIPLIER} points and ${STAKE_COIN_LOSS} coins.`,
            )}
          </p>
          <p className="text-ink-500 mt-1 text-caption">
            {t(
              `还等：${stakePending(m).map(nameOf).join('、')}`,
              `Still waiting: ${stakePending(m).map(nameOf).join(', ')}`,
            )}
          </p>
          <div className="mt-3 flex gap-2">
            <Button
              className="flex-1"
              variant="primary"
              onClick={() =>
                updateMatch(m.id, { stakeOk: [...(m.stakeOk ?? []), meId] })
              }
            >
              {t('我同意', 'I am in')}
            </Button>
            {/*
              不同意就直接把加注撤掉 —— 加注是全体的事，一个人不干就不成立。
              留着一个「等某人」的僵局，只会让那一场永远开不了。
            */}
            <Button
              className="flex-1"
              variant="soft"
              onClick={() =>
                updateMatch(m.id, {
                  staked: undefined,
                  stakeBy: undefined,
                  stakeOk: undefined,
                })
              }
            >
              {t('不加注', 'No thanks')}
            </Button>
          </div>
        </div>
      ))}
    </>
  )
}

