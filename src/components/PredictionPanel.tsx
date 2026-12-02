import { useMemo, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useApp } from '@/store/useApp'
import { Button, cx } from '@/components/ui'
import { STAKES, canPredict, lockedStake, poolOf, predictionOpen, settle } from '@/lib/predictions'
import { avatarOf } from '@/store/useApp'
import { balanceOf, progressOf } from '@/lib/avatar'
import type { Match, TeamSide } from '@/types'

/* ------------------------------------------------------------------ *
 * 赛前竞猜面板。记分屏上、第一分之前出现。
 *
 * 场上的人只看得到彩池（「场边押了多少」），自己不能押 ——
 * 押自己输就能故意输球赚钱。
 * ------------------------------------------------------------------ */

export function PredictionPanel({
  match,
  nameOf,
}: {
  match: Match
  nameOf: (id: string) => string
}) {
  const t = useT()
  const meId = useApp((s) => s.meId)
  const predictions = useApp((s) => s.predictions)
  const matches = useApp((s) => s.matches)
  const avatars = useApp((s) => s.avatars)
  const predict = useApp((s) => s.predict)
  const unpredict = useApp((s) => s.unpredict)

  const mine = predictions.find((p) => p.matchId === match.id && p.by === meId)
  const [pick, setPick] = useState<TeamSide | null>(null)
  const [stake, setStake] = useState<number>(STAKES[0])

  const pool = useMemo(() => poolOf(match.id, match, predictions), [match, predictions])
  /* 可用 = 余额 − 别的场押着还没开奖的；改押这一场时，这一场原来押的要加回来 */
  const available = useMemo(() => {
    if (!meId) return 0
    const coins = progressOf(meId, matches, predictions).coins
    const locked = lockedStake(meId, matches, predictions) - (mine?.stake ?? 0)
    return Math.max(0, balanceOf(avatarOf(avatars, meId), coins) - locked)
  }, [meId, matches, predictions, avatars, mine])

  if (!predictionOpen(match)) return null
  const teamName = (s: TeamSide) => (s === 'A' ? match.teamA : match.teamB).map(nameOf).join(' / ')
  const may = canPredict(match, meId)

  return (
    <div className="border-line bg-surface mx-5 mt-3 rounded-card border px-4 py-3">
      <div className="flex items-baseline justify-between">
        <p className="text-label font-semibold">{t('🎲 赛前竞猜', '🎲 Pick the winner')}</p>
        <p className="text-ink-500 text-caption">
          {pool.bettors
            ? t(
                `${pool.bettors} 人押 · A ${pool.A} : B ${pool.B} 金币`,
                `${pool.bettors} in · A ${pool.A} : B ${pool.B} coins`,
              )
            : t('还没人押', 'No picks yet')}
        </p>
      </div>

      {!meId ? (
        <p className="text-ink-500 mt-1.5 text-caption">
          {t('先在「我的」里建好自己，才能押。', 'Set yourself up under Me to join in.')}
        </p>
      ) : !may ? (
        <p className="text-ink-500 mt-1.5 text-caption">
          {t('你在场上，不能押这一场 —— 看看场边怎么押你。', 'You’re playing, so you can’t pick — see how the sideline is betting on you.')}
        </p>
      ) : mine ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-ink-900 min-w-0 text-label">
            {t(
              `你押了 ${teamName(mine.pick)} · ${mine.stake} 金币`,
              `You picked ${teamName(mine.pick)} · ${mine.stake} coins`,
            )}
          </p>
          <button onClick={() => unpredict(match.id)} className="text-brand-600 shrink-0 text-label font-semibold">
            {t('撤回', 'Undo')}
          </button>
        </div>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {(['A', 'B'] as TeamSide[]).map((s) => (
              <button
                key={s}
                onClick={() => setPick(s)}
                className={cx(
                  'rounded-btn border px-2 py-2 text-label',
                  pick === s ? 'border-brand-600 bg-brand-50 font-semibold' : 'border-line',
                )}
              >
                <span className="block truncate">{teamName(s)}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            {STAKES.map((n) => (
              <button
                key={n}
                onClick={() => setStake(n)}
                disabled={n > available}
                className={cx(
                  'flex-1 rounded-btn border py-1.5 text-label disabled:opacity-30',
                  stake === n ? 'border-brand-600 bg-brand-50 font-semibold' : 'border-line',
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <Button
            block
            variant="primary"
            disabled={!pick || stake > available}
            onClick={() => pick && predict(match.id, pick, stake)}
          >
            {t(`押 ${stake} 金币`, `Bet ${stake} coins`)}
          </Button>
          <p className="text-ink-500 text-caption">
            {t(
              `可用 ${available} 金币。猜对的人平分押错那边的金币；大家都押同一边就原样退回。第一分之后不能再押。`,
              `${available} coins available. Winners split what the other side put in; if everyone picks the same side, it’s all refunded. Closes at the first point.`,
            )}
          </p>
        </div>
      )}
    </div>
  )
}

/** 赛后：这一场的竞猜谁赢谁输。没人押或者全退回就不出现 */
export function PredictionResult({ match, nameOf }: { match: Match; nameOf: (id: string) => string }) {
  const t = useT()
  const predictions = useApp((s) => s.predictions)
  const net = useMemo(() => [...settle(match, predictions)], [match, predictions])
  if (net.length === 0) return null
  return (
    <div className="border-line bg-surface rounded-card border px-4 py-3">
      <p className="text-ink-500 text-label">{t('🎲 竞猜结果', '🎲 Picks')}</p>
      <div className="mt-1.5 space-y-1">
        {net
          .sort((a, b) => b[1] - a[1])
          .map(([id, n]) => (
            <p key={id} className="flex justify-between text-[15px]">
              <span className="text-ink-900">{nameOf(id)}</span>
              <span className={cx('tnum font-semibold', n >= 0 ? 'text-brand-700' : 'text-danger-600')}>
                {n >= 0 ? `+${n}` : n}
              </span>
            </p>
          ))}
      </div>
    </div>
  )
}
