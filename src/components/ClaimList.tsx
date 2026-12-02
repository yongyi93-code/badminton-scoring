import { useMemo, useState } from 'react'
import { useT } from '@/lib/i18n'
import { Button } from '@/components/ui'
import { useApp } from '@/store/useApp'
import { claimable, gamesOf, playedTogether } from '@/lib/claimPlayer'
import type { Player } from '@/types'

/* ------------------------------------------------------------------ *
 * 「别人帮你加过名字？」—— 从名单里挑一个认回来
 *
 * 两处用：
 *   建自己的时候（还没有名字）  挑中了 = 那个名字直接成为你
 *   已经有名字了               挑中了 = 那个名字的战绩并进你现在的名字
 *
 * 挑之前先确认一次，并把「打过几场」摆出来：名单里同名的、
 * 名字相近的都有，场数是最容易让人认出哪个才是自己的线索。
 * ------------------------------------------------------------------ */

export function ClaimList({
  meId,
  onPick,
}: {
  /** 已经有名字了就传进来 —— 那时挑中的是「并过来」，不是「就是我」 */
  meId: string | null
  /** 确认之后。返回一句错误就留在这一屏显示，返回 null 表示办完了 */
  onPick: (p: Player) => string | null
}) {
  const t = useT()
  const players = useApp((s) => s.players)
  const matches = useApp((s) => s.matches)
  const list = useMemo(
    () =>
      claimable(players, meId)
        .map((p) => ({ p, games: gamesOf(p.id, matches) }))
        .sort((a, b) => b.games - a.games || a.p.name.localeCompare(b.p.name)),
    [players, matches, meId],
  )
  const [picked, setPicked] = useState<{ p: Player; games: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (list.length === 0) {
    return (
      <p className="text-ink-500 text-caption">
        {t(
          '名单上没有可以认领的名字 —— 别人帮你加的名字要在同一个球群里才看得到。',
          'No names to claim here — a name someone added for you shows up only in the same club.',
        )}
      </p>
    )
  }

  if (picked) {
    const clash = meId ? playedTogether(picked.p.id, meId, matches) : 0
    return (
      <div className="space-y-3">
        <p className="text-ink-900 text-[15px]">
          {meId
            ? t(
                `把「${picked.p.name}」的 ${picked.games} 场战绩并进你现在的名字？并完「${picked.p.name}」这个名字就收起来了。`,
                `Merge the ${picked.games} games under “${picked.p.name}” into your name? “${picked.p.name}” is then retired.`,
              )
            : t(
                `「${picked.p.name}」就是你？之前的 ${picked.games} 场战绩都会归到你的账号。`,
                `Are you “${picked.p.name}”? Their ${picked.games} games become yours.`,
              )}
        </p>
        <p className="text-ink-500 text-caption">
          {t(
            '只认你自己的名字。认错了会把别人的战绩算到你头上，球群里的人都看得到。',
            'Only claim your own name — claiming someone else’s puts their record under you, and everyone in the club sees it.',
          )}
        </p>
        {clash > 0 && (
          <p className="text-danger-600 text-caption">
            {t(
              `你和「${picked.p.name}」同场打过 ${clash} 场 —— 那就不是你。`,
              `You and “${picked.p.name}” played in the same match ${clash} time(s), so that isn’t you.`,
            )}
          </p>
        )}
        {error && <p className="text-danger-600 text-caption">{error}</p>}
        <Button
          block
          variant="primary"
          size="lg"
          disabled={clash > 0}
          onClick={() => {
            const err = onPick(picked.p)
            if (err) setError(err)
            else setPicked(null)
          }}
        >
          {meId ? t('并过来', 'Merge') : t('对，就是我', 'Yes, that’s me')}
        </Button>
        <Button
          block
          onClick={() => {
            setPicked(null)
            setError(null)
          }}
        >
          {t('不是，回去', 'No, go back')}
        </Button>
      </div>
    )
  }

  return (
    <div className="border-line divide-line divide-y overflow-hidden rounded-xl border">
      {list.map(({ p, games }) => (
        <button
          key={p.id}
          onClick={() => setPicked({ p, games })}
          className="active:bg-fill flex w-full items-center gap-3 px-3.5 py-3 text-left"
        >
          <span className="text-ink-900 min-w-0 flex-1 truncate text-[15px]">{p.name}</span>
          <span className="text-ink-500 tnum shrink-0 text-caption">
            {t(`${games} 场`, `${games} games`)}
          </span>
        </button>
      ))}
    </div>
  )
}
