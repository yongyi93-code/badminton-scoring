import { useT } from '@/lib/i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { rosterForSession, useApp } from '@/store/useApp'
import { unlockedBy } from '@/lib/achievements'
import { PredictionResult } from '@/components/PredictionPanel'
import { useNav } from '@/store/useNav'
import {
  Body,
  BottomBar,
  Button,
  Card,
  EmptyState,
  Pill,
  Screen,
  TopBar,
  cx,
} from '@/components/ui'
import { Avatar } from '@/components/PlayerBits'
import { RankChip } from '@/components/RankMedal'
import {
  levelOf,
  outcomeOf,
  tierName,
  BLOWOUT_MULTIPLIER,
  MIN_SCORING_MS,
  STAKE_MULTIPLIER,
  STAKED_BLOWOUT_MULTIPLIER,
  REPEAT_FULL,
  REPEAT_HALF,
  UPSET_MULTIPLIER,
  type MatchImpact,
} from '@/lib/avatar'
import { gamesWon } from '@/lib/scoring'
import { matchWinnerBySets } from '@/lib/ranking'
import { signed } from '@/lib/format'
import {
  confirmPending,
  confirmers,
  disputed,
  disputers,
  opponentConfirmed,
  voided,
} from '@/lib/confirm'
import { DEFAULT_RULES, type Match, type Player, type TeamSide } from '@/types'

/* ------------------------------------------------------------------ *
 * 赛后结算（规格 §F）
 *
 * 一场打完，最想知道的两件事：赢了没有，以及这一场值多少分。
 * 原来打完直接弹回看板，那两件事一件都没说 —— MMR 静悄悄地变了，
 * 只有下次翻排行榜才发现。
 *
 * 这一屏只读：所有数字都是从比赛记录重放出来的（outcomeOf），
 * 不落库、也不改任何东西。退回去改比分，这里的数字跟着就变。
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 比分确认到哪一步了
 *
 * 按完「打完」落到这一屏的，多半就是记分的那个人 —— 所以这里不给
 * 他确认按钮（他确认自己记的分没有意义），只告诉他现在是什么状态。
 * 要表态的人在看板最上面那一条里点，见 SessionBoard 的 ConfirmBar。
 *
 * 一个人都不用问的时候（对手都没装 App）整块不出现：
 * 一行「还等 0 个人」什么也没说，只是占着地方。
 * ------------------------------------------------------------------ */
function ConfirmLine({
  match,
  players,
  nameOf,
}: {
  match: Match
  players: Player[]
  nameOf: (id: string) => string
}) {
  const t = useT()
  /*
   * 作废那种情形这里不用管：整个这一块只在「有 MMR 账」的那一支里
   * 才渲染，而作废的场次根本走不到那一支（下面那个 voided 分支先接住了）。
   * 在这儿再写一遍的话，那段话永远不会出现在任何人的屏幕上。
   */
  if (confirmers(match, players).length === 0) return null

  if (disputed(match)) {
    /*
     * 名字从 disputers 取，不是从 disputedBy。
     *
     * 只读 disputedBy 的话，新版本提的每一条异议这里都是**空名字**
     * （新的写在 disputes 里，老的那个字段活了不到一个下午）——
     * 出来的是一句「 说这个比分不对」，而看的人只能挨个去问。
     */
    const who = disputers(match).map(nameOf).join(t('、', ', '))
    return (
      <p className="text-danger-600 px-1 text-caption">
        {t(
          `${who} 说这个比分不对。回看板把这一场退回来改。`,
          `${who} says this score is wrong — send it back from the board to fix it.`,
        )}
      </p>
    )
  }

  if (opponentConfirmed(match)) {
    return (
      <p className="text-ink-500 px-1 text-caption">
        {t('✓ 对手确认过这个比分', '✓ The opponent confirmed this score')}
      </p>
    )
  }

  const pending = confirmPending(match, players)
  if (pending.length === 0) return null
  return (
    <p className="text-ink-500 px-1 text-caption">
      {t(
        `等 ${pending.map(nameOf).join('、')} 看一眼比分。没人说不对就算数 —— 不用等。`,
        `Waiting for ${pending.map(nameOf).join(', ')} to look. Silence counts as agreement — nothing is on hold.`,
      )}
    </p>
  )
}

/** 数字滚上去。跑一次就停，不循环 —— 这是个结果，不是个进度条 */
function useCountUp(target: number, enabled: boolean) {
  const [value, setValue] = useState(enabled ? 0 : target)
  const raf = useRef(0)

  useEffect(() => {
    if (!enabled) {
      setValue(target)
      return
    }
    const start = performance.now()
    const DURATION = 650
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION)
      // easeOutCubic：开头快、末尾慢，停下来的那一下才像「落定」
      const eased = 1 - Math.pow(1 - t, 3)
      setValue(Math.round(target * eased))
      if (t < 1) raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [target, enabled])

  return value
}

/** 系统里关了动效就一切从简 —— 这一屏的动画纯属锦上添花，不承载信息 */
function usePrefersMotion() {
  const [ok, setOk] = useState(true)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const mq = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setOk(!mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  return ok
}

function ImpactRow({
  impact,
  name,
  animate,
  delay,
}: {
  impact: MatchImpact
  name: string
  animate: boolean
  delay: number
}) {
  const t = useT()
  const avatar = useApp((s) => s.avatars.find((a) => a.playerId === impact.playerId))
  const [shown, setShown] = useState(!animate)

  useEffect(() => {
    if (!animate) return
    const id = window.setTimeout(() => setShown(true), delay)
    return () => window.clearTimeout(id)
  }, [animate, delay])

  const delta = useCountUp(Math.abs(impact.delta), animate && shown)
  const before = levelOf(impact.mmrBefore)
  const after = levelOf(impact.mmrAfter)
  const promoted = after.index > before.index
  const demoted = after.index < before.index

  return (
    <div
      className={cx(
        'flex items-center gap-3 rounded-xl border px-3.5 py-3 transition-all duration-300',
        impact.won ? 'border-brand-500/40 bg-brand-50' : 'border-line bg-surface',
        shown ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
      )}
    >
      <Avatar name={name} avatar={avatar} playerId={impact.playerId} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{name}</p>
        <p className="tnum text-ink-500 text-caption">
          {t(
            `Points ${impact.mmrBefore} → ${impact.mmrAfter}`,
            `Points ${impact.mmrBefore} → ${impact.mmrAfter}`,
          )}
          {/*
            加注输了金币会是负的，那一笔尤其要写出来 ——
            扣钱不说，比不扣还伤。0 就不写，免得每一行都挂个「金币 0」。
          */}
          {impact.coins !== 0 &&
            t(
              ` · 金币 ${signed(impact.coins)}`,
              ` · ${signed(impact.coins)} coins`,
            )}
        </p>
        {/*
          升段是这一屏的高光时刻，不能直接拿 tier.color 当文字色 ——
          先锋、卫士那几档本来就是浅灰绿浅灰蓝，压在浅色底上像被禁用了。
          RankChip 自带底色和描边，浅色段位也压得住。
        */}
        {promoted && (
          <span className="mt-1 inline-flex items-center gap-1.5">
            <span className="text-brand-600 text-caption font-semibold">
              {t('升段', 'Promoted')}
            </span>
            <RankChip level={after} />
          </span>
        )}
        {demoted && (
          <p className="text-ink-500 mt-1 text-caption">
            {t(`掉到 ${tierName(after.tier)}`, `Down to ${tierName(after.tier)}`)}
          </p>
        )}
      </div>
      <span
        className={cx(
          'tnum shrink-0 text-lg font-bold',
          impact.delta > 0
            ? 'text-brand-600'
            : impact.delta < 0
              ? 'text-danger-600'
              : 'text-ink-500',
        )}
      >
        {/*
          扣到 0 封底的那些人这里就是 0，不写成 −10。
          显示名义值会让人对不上自己的 MMR —— 明明写着 −10，分却没少。
        */}
        {impact.delta === 0 ? '0' : signed(impact.delta > 0 ? delta : -delta)}
      </span>
    </div>
  )
}

export function MatchResult({ matchId }: { matchId: string }) {
  const t = useT()
  const match = useApp((s) => s.matches.find((m) => m.id === matchId))
  const allMatches = useApp((s) => s.matches)
  const players = useApp((s) => s.players)
  const session = useApp((s) => s.sessions.find((x) => x.id === match?.sessionId))
  const back = useNav((s) => s.back)
  const replace = useNav((s) => s.replace)
  const motion = usePrefersMotion()

  const names = useMemo(
    () => rosterForSession(players, session),
    [players, session],
  )
  const outcome = useMemo(
    () => (match ? outcomeOf(allMatches, match.id) : null),
    [allMatches, match],
  )
  const sessions = useApp((s) => s.sessions)
  /* 这一场让谁拿到了新徽章。打完那一刻最想看到的就是这个 */
  const unlocks = useMemo(
    () =>
      match
        ? [...match.teamA, ...match.teamB]
            .map((id) => ({ id, badges: unlockedBy(match.id, id, allMatches, sessions) }))
            .filter((u) => u.badges.length > 0)
        : [],
    [match, allMatches, sessions],
  )

  if (!match) {
    return (
      <Screen>
        <TopBar title={t('比赛不存在', 'Match not found')} onBack={back} />
        <Body>
          <EmptyState title={t('这场比赛已经被删掉了', 'This match was deleted')} />
        </Body>
      </Screen>
    )
  }

  const nameOf = (id: string) => names.get(id)?.name ?? '?'
  const teamName = (side: TeamSide) =>
    (side === 'A' ? match.teamA : match.teamB).map(nameOf).join(' / ')
  // 规则跟着球局走；球局没了（理论上不该发生）就退回默认规则
  const sets = gamesWon(match.games, session?.rules ?? DEFAULT_RULES)
  /*
   * 胜负看比赛本身，不看 outcome —— 友谊赛是有输赢的，
   * 只是不进 MMR，所以它的 outcome 是 null。
   * 拿 outcome 判胜负会让友谊赛显示成「没有分出胜负」。
   */
  const winner = matchWinnerBySets(match)

  /** 赢的那队排前面 —— 这一屏是给赢家看的 */
  const ordered = outcome
    ? [
        ...outcome.impacts.filter((i) => i.won),
        ...outcome.impacts.filter((i) => !i.won),
      ]
    : []

  /*
   * 记分屏是被 replace 掉的，所以栈里紧挨着下面那层就是看板 ——
   * 直接 back() 就回去了。再 replace 一个看板上去会变成两层看板。
   */
  const backToBoard = back

  return (
    <Screen>
      <TopBar
        title={t('这一场打完了', 'Match done')}
        subtitle={session?.venue || undefined}
        onBack={backToBoard}
      />
      <Body>
        {/* 比分：这一屏最大的那个数字 */}
        <Card
          className={cx(
            'text-center transition-all duration-500',
            winner && 'border-brand-500/40 bg-brand-50',
          )}
        >
          {winner ? (
            <>
              <p className="text-ink-500 text-caption">{t('获胜', 'Winner')}</p>
              <p className="mt-1 text-xl font-bold">{teamName(winner)}</p>
            </>
          ) : (
            <p className="text-ink-700 font-semibold">
              {t('这一场没有分出胜负', 'No winner recorded')}
            </p>
          )}

          {/*
            一局定胜负的时候「1 : 0」什么都没说，大家要看的是 21:12。
            三局两胜才反过来 —— 那时局分是结果，每局比分是过程。
          */}
          {match.games.length === 1 ? (
            <p className="tnum text-display mt-2">
              {match.games[0].a} : {match.games[0].b}
            </p>
          ) : (
            <>
              <p className="tnum text-display mt-2">
                {sets.A} : {sets.B}
              </p>
              <p className="text-ink-500 mt-1 text-caption">
                {match.games.map((g) => `${g.a}-${g.b}`).join('  ')}
              </p>
            </>
          )}

          {/*
            几个标记都可能同时成立，就都显示 —— 但加成不叠加（见 replayMatches）。
            所以碾压那一枚写「MMR 和金币都双倍」，爆冷那一枚只写 MMR：
            两枚一起出现时，人看到的仍然是「MMR 双倍、金币双倍」，没有矛盾。

            加注 + 碾压是唯一会叠的一档（三倍）。那时候不能还挂两枚双倍 ——
            两枚 2 倍摆在一起，人读出来的是 2 倍或者 4 倍，就是不会是 3 倍。
            所以那一档合成一枚，把真正拿到手的倍数直接写在上面。
          */}
          {(outcome?.upset || outcome?.blowout || outcome?.staked) &&
            !outcome?.tooQuick && (
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {outcome?.staked && outcome?.blowout ? (
                <Pill tone="brand">
                  {t(
                    `加注 + 碾压 · 积分和金币都 ${STAKED_BLOWOUT_MULTIPLIER} 倍`,
                    `Staked blowout · ${STAKED_BLOWOUT_MULTIPLIER}× points and coins`,
                  )}
                </Pill>
              ) : (
                <>
                  {outcome?.staked && (
                    <Pill tone="brand">
                      {t(
                        `加注 · 积分和金币都 ${STAKE_MULTIPLIER} 倍`,
                        `Staked · ${STAKE_MULTIPLIER}× points and coins`,
                      )}
                    </Pill>
                  )}
                  {outcome?.blowout && (
                    <Pill tone="brand">
                      {t(
                        `碾压 · 积分和金币都 ${BLOWOUT_MULTIPLIER} 倍`,
                        `Blowout · ${BLOWOUT_MULTIPLIER}× points and coins`,
                      )}
                    </Pill>
                  )}
                </>
              )}
              {outcome?.upset && (
                <Pill tone="warn">
                  {t(
                    `爆冷 · 积分 ${UPSET_MULTIPLIER} 倍`,
                    `Upset · ${UPSET_MULTIPLIER}× points`,
                  )}
                </Pill>
              )}
            </div>
          )}

          {/*
            赢了却没拿到分，一定要当场说清楚为什么。
            不说的话，人只会看到「赢了，+0」，然后开始怀疑这个 App 坏了 ——
            那比不加这两条规矩还糟。
          */}
          {outcome?.tooQuick && (
            <div className="border-line bg-surface mt-3 rounded-card border p-3 text-left">
              <p className="text-ink-900 text-label font-semibold">
                {t(
                  `这一场不到 ${MIN_SCORING_MS / 60_000} 分钟，不算积分和金币`,
                  `Under ${MIN_SCORING_MS / 60_000} minutes — no points or coins`,
                )}
              </p>
              <p className="text-ink-500 mt-1 text-caption">
                {t(
                  '从点开记分算到记最后一分。真打完的球没这么快 —— 如果这一场是打完之后才补录的，下次开打时先摆上场、打完再收，时间就对得上了。战绩里照样记这一场。',
                  'Measured from when the match went on court to the last point. A real game takes longer — if you entered this one after the fact, put it on court when play starts next time. The match still counts in your record.',
                )}
              </p>
            </div>
          )}

          {/*
            加过注但没算数：这一场是「直接输入最终比分」录的。
            不说的话，加注的人会以为双倍进去了，结果只拿到单倍 ——
            那种沉默最伤，因为他会觉得是 App 吞了他的注。
          */}
          {match.staked && outcome != null && !outcome.staked && !outcome.tooQuick && (
            <div className="border-line bg-surface mt-3 rounded-card border p-3 text-left">
              <p className="text-ink-900 text-label font-semibold">
                {t('这一场的加注没算数', 'The stake did not apply')}
              </p>
              <p className="text-ink-500 mt-1 text-caption">
                {t(
                  '加注只对一分一分记下来的场次有效。这一场是直接输入最终比分的 —— 那种录法是打完之后才录的，按下加注的时候谁赢已经知道了。',
                  'Stakes only count on matches scored point by point. This one had its final score typed in after play, when the result was already known.',
                )}
              </p>
            </div>
          )}

          {outcome != null &&
            !outcome.tooQuick &&
            outcome.repeats >= REPEAT_FULL && (
              <div className="border-line bg-surface mt-3 rounded-card border p-3 text-left">
                <p className="text-ink-900 text-label font-semibold">
                  {outcome.repeats >= REPEAT_HALF
                    ? t(
                        `同一组人这个球局第 ${outcome.repeats + 1} 场，这一场不再计分`,
                        `Same lineup, match ${outcome.repeats + 1} this session — no longer counting`,
                      )
                    : t(
                        `同一组人这个球局第 ${outcome.repeats + 1} 场，这一场算一半`,
                        `Same lineup, match ${outcome.repeats + 1} this session — counts half`,
                      )}
                </p>
                <p className="text-ink-500 mt-1 text-caption">
                  {t(
                    '反复赢同一组人，一场比一场值钱少。换个搭档或换个对手就恢复全额。',
                    'Beating the same lineup again and again is worth less each time. Switch partners or opponents to go back to full.',
                  )}
                </p>
              </div>
            )}
        </Card>

        <PredictionResult match={match} nameOf={nameOf} />

        {unlocks.length > 0 && (
          <Card>
            <p className="text-ink-500 text-label">{t('🏅 解锁新成就', '🏅 New badges')}</p>
            <div className="mt-2 space-y-1.5">
              {unlocks.flatMap((u) =>
                u.badges.map((b) => (
                  <p key={`${u.id}-${b.id}`} className="text-ink-900 text-[15px]">
                    <span className="mr-1.5">{b.emoji}</span>
                    {t(
                      `${names.get(u.id)?.name ?? '有人'} 拿到「${b.title[0]}」`,
                      `${names.get(u.id)?.name ?? 'Someone'} earned “${b.title[1]}”`,
                    )}
                  </p>
                )),
              )}
            </div>
          </Card>
        )}

        {/*
          四种情况各说各的：
          作废的这一场不作数；友谊赛本来就不进 MMR；没分出胜负的场次
          也没有账；正常打完的才有下面这张表。

          作废要排在**最前面**，而且必须自己一支：作废之后 outcomeOf
          查不到这一场（它已经被 decidedMatches 挡掉了），掉进下面那支
          就会写成「这一场没有分出胜负」—— 而屏幕上明明摆着 21-18。
          那种自相矛盾比什么都不说更让人怀疑这个 App。
        */}
        {voided(match) ? (
          <Card>
            <p className="text-ink-700 text-sm">
              {t(
                '这一场作废了，不算进任何人的积分、段位和金币 —— 两边报的比分对不上，管理员不在场判不了谁对。',
                'This match is void: no points, tier or coins for anyone — the two sides reported different scores and an admin was not there to judge.',
              )}
            </p>
            <p className="text-ink-500 mt-1.5 text-caption">
              {t(
                '比分还留着，只是不作数。谈拢了回看板恢复，分照样会补回来。',
                'The score is still here, it just does not count. Settle it, restore it from the board, and the points come back.',
              )}
            </p>
          </Card>
        ) : match.friendly ? (
          <Card>
            <p className="text-ink-700 text-sm">
              {t(
                '友谊赛成绩单独记，不算进积分、段位和累计排行榜。',
                'Club matches are kept separate — no points, tier or all-time leaderboard.',
              )}
            </p>
          </Card>
        ) : !outcome ? (
          <Card>
            <p className="text-ink-700 text-sm">
              {t(
                '这一场没有分出胜负，所以没有积分变化。',
                'No winner, so no points changed hands.',
              )}
            </p>
          </Card>
        ) : (
          <>
            <p className="text-ink-500 px-1 text-label">
              {t('这一场的积分', 'Points from this match')}
            </p>
            <div className="space-y-2">
              {ordered.map((impact, i) => (
                <ImpactRow
                  key={impact.playerId}
                  impact={impact}
                  name={nameOf(impact.playerId)}
                  animate={motion}
                  /* 一个一个落下来，比一整块同时冒出来好读 */
                  delay={i * 90}
                />
              ))}
            </div>
            <p className="text-ink-500 px-1 text-caption">
              {t(
                '积分和金币都是从比赛记录实时算的。回看板把这一场退回来改比分，这里的数字跟着就变。',
                'Points and coins are computed from the match records. Send this match back from the board and these numbers follow.',
              )}
            </p>
            <ConfirmLine match={match} players={players} nameOf={nameOf} />
          </>
        )}
      </Body>

      <BottomBar>
        <div className="space-y-2">
          <Button variant="primary" size="lg" block onClick={backToBoard}>
            {t('回看板', 'Back to the board')}
          </Button>
          {session && (
            <Button
              variant="soft"
              block
              onClick={() => replace({ name: 'summary', sessionId: session.id })}
            >
              {t('看今晚结算', 'Tonight’s wrap-up')}
            </Button>
          )}
        </div>
      </BottomBar>
    </Screen>
  )
}
