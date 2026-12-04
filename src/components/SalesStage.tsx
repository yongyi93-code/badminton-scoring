import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { cx, inputClass } from '@/components/ui'
import { Joystick } from '@/components/Joystick'
import { useT } from '@/lib/i18n'
import type { SeatItem } from '@/lib/sales'
import { humansOf, toOfficeState, webglOk } from '@/lib/officeScene'
import { joinWalk, SAY_MAX, WALK_EMOJIS, type WalkAct, type WalkLink, type WalkPos } from '@/lib/salesWalk'
import type { Office } from '@/office/mount'
import type { PlayerView } from '@/office/scene'

/* ------------------------------------------------------------------ *
 * 销售室的「舞台」：组长办公室的 3D 场景（AI 员工 + 后排 6 个销售座位，
 * 坐着的人画成普通上班族，头上有名字）。
 *
 * 场景连同 three.js 是懒加载的（@/office/mount），主包不变大。
 * 下载中、或者这台机器画不了 WebGL，就是原来的 6 个座位格子。
 * scene 是服务端的 office.scene_state（{ agents: { id: 状态 } }），
 * 翻成场景 update() 要的样子再喂进去。
 *
 * legacyFull：组长设了「旧客户全开」才画完整装修的办公室，不然是基础办公室；
 * 变了就重新搭一次场景。
 *
 * 手机上：舞台固定高度；平时手指滑过去是滚页面，按「转动视角」才转镜头。
 *
 * 走来走去（walk）：舞台进这间办公室的频道（salesWalk），别人在走就画出来。
 * walk.active 时舞台铺满整个屏幕：左下摇杆走路、拖画面转镜头，右下表情 / 动作 /
 * 说话；走到空座位旁边出现「坐下」。自己的位置一秒几次广播出去（没动就 2 秒一次）。
 * ------------------------------------------------------------------ */

export type StageWalk = {
  officeId: string
  /** 自己（频道里的 id 和名牌）；没登录 → null，就不进频道 */
  me: { id: string; name: string } | null
  /** 正在走 */
  active: boolean
  /** 从几号座位站起来（人物站在那张椅子后面）；null = 从销售区中间开始 */
  startSeat: number | null
  /** 空着的座位：走到旁边会出现「坐下」 */
  freeSeats: number[]
  /** 舞台下面「站起来 / 走走」的按钮；不给就没有 */
  start?: { label: string; onClick: () => void; disabled?: boolean }
  onSit: (seat: number) => void
  onExit: () => void
}

export type SalesStageProps = {
  seats: SeatItem[]
  scene: object | null
  /** 完整装修（offices.legacy_full）；不给 = 基础办公室 */
  legacyFull?: boolean
  /** 座位上的动作（第一个空座位上摆「去销售部」按钮） */
  seatAction?: (seat: SeatItem) => ReactNode
  /** 在办公室里走来走去；不给 = 只看 */
  walk?: StageWalk
}

type Mode = 'loading' | '3d' | 'tiles'

export function SalesStage({ seats, scene, legacyFull = false, seatAction, walk }: SalesStageProps) {
  const t = useT()
  const [mode, setMode] = useState<Mode>(() => (webglOk() ? 'loading' : 'tiles'))
  const [interact, setInteract] = useState(false)
  /* 每搭好一次场景 +1：重新搭之后把人和状态再喂一遍 */
  const [built, setBuilt] = useState(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const labelsRef = useRef<HTMLDivElement>(null)
  const officeRef = useRef<Office | null>(null)
  const want3d = mode !== 'tiles'

  useEffect(() => {
    if (!want3d) return
    let gone = false
    import('@/office/mount')
      .then(({ mountOffice }) => {
        if (gone || !stageRef.current || !labelsRef.current) return
        officeRef.current = mountOffice(stageRef.current, labelsRef.current, { full: legacyFull })
        setMode('3d')
        setBuilt((n) => n + 1)
      })
      .catch(() => {
        if (!gone) setMode('tiles')
      })
    return () => {
      gone = true
      officeRef.current?.dispose()
      officeRef.current = null
    }
  }, [want3d, legacyFull])

  const someone = t('有人', 'Someone')
  useEffect(() => {
    const office = officeRef.current
    if (mode !== '3d' || !office) return
    office.update(toOfficeState(scene))
    office.setHumans(humansOf(seats, someone))
  }, [mode, scene, seats, someone, built])

  /* ---------- 走来走去 ---------- */
  const officeId = walk?.officeId
  const meId = walk?.me?.id
  const meName = walk?.me?.name ?? ''
  const walking = !!walk?.active && mode === '3d' && !!meId
  const walkers = useRef(new Map<string, { p: WalkPos; at: number }>())
  const link = useRef<WalkLink | null>(null)
  const startSeat = useRef<number | null>(null)
  startSeat.current = walk?.startSeat ?? null
  const [near, setNear] = useState<number | null>(null)
  const [panel, setPanel] = useState<'emote' | 'act' | 'say' | null>(null)
  /* 走路时的视角：上帝视角（高高往下看）或跟在身后；记在这台手机上 */
  const [view, setView] = useState<PlayerView>(savedView)
  const viewRef = useRef(view)
  const [line, setLine] = useState('')
  const lastSay = useRef(0)

  /* 进频道：别人在走就画出来（看的人也进，坐着也看得到大家在走） */
  useEffect(() => {
    if (mode !== '3d' || !officeId || !meId) return
    const push = () => officeRef.current?.setPlayers([...walkers.current.values()].map((w) => w.p))
    const l = joinWalk(officeId, { id: meId, name: meName }, {
      pos: (p) => {
        walkers.current.set(p.id, { p, at: Date.now() })
        push()
      },
      say: (id, text) => officeRef.current?.playerSay(id, text),
      emote: (id, emoji) => officeRef.current?.playerEmote(id, emoji),
      act: (id, act) => officeRef.current?.playerAct(id, act),
      bye: (id) => {
        walkers.current.delete(id)
        push()
      },
    })
    link.current = l
    /* 8 秒没消息 = 走了（关掉 app、断线） */
    const prune = setInterval(() => {
      const now = Date.now()
      let gone = false
      for (const [id, w] of walkers.current)
        if (now - w.at > 8000) {
          walkers.current.delete(id)
          gone = true
        }
      if (gone) push()
    }, 2000)
    return () => {
      clearInterval(prune)
      l?.close()
      link.current = null
      walkers.current.clear()
    }
  }, [mode, officeId, meId, meName, built])

  /* 自己在走：站进场景，位置一秒几次发出去，看看旁边有没有座位 */
  useEffect(() => {
    const office = officeRef.current
    if (!walking || !office || !meId) return
    office.playerView(viewRef.current)
    office.startPlayer({ id: meId, name: meName, seat: startSeat.current })
    let last = ''
    let lastAt = 0
    const tick = setInterval(() => {
      const s = office.playerState()
      if (!s) return
      const key = JSON.stringify(s)
      const now = Date.now()
      if (key !== last || now - lastAt > 2000) {
        link.current?.sendPos(s)
        last = key
        lastAt = now
      }
      setNear(office.nearSeat())
    }, 150)
    const scroll = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      clearInterval(tick)
      document.body.style.overflow = scroll
      link.current?.bye()
      setNear(null)
      setPanel(null)
      /* 舞台还在（不是整个拆掉）才回到看全景 */
      if (officeRef.current === office) {
        office.stopPlayer()
        office.focusRoom('workspace')
      }
    }
  }, [walking, meId, meName, built])

  const changeView = (v: PlayerView) => {
    setView(v)
    viewRef.current = v
    officeRef.current?.playerView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* 记不住就下次再选 */
    }
  }

  const emote = (e: string) => {
    if (!meId) return
    officeRef.current?.playerEmote(meId, e)
    link.current?.emote(e)
    setPanel(null)
  }
  const doAct = (a: WalkAct) => {
    if (!meId) return
    officeRef.current?.playerAct(meId, a)
    link.current?.act(a)
    setPanel(null)
  }
  const say = () => {
    const text = line.trim().slice(0, SAY_MAX)
    /* 一秒最多一句：不让人刷屏 */
    if (!text || !meId || Date.now() - lastSay.current < 1000) return
    lastSay.current = Date.now()
    officeRef.current?.playerSay(meId, text)
    link.current?.say(text)
    setLine('')
    setPanel(null)
  }
  const ACTS: { act: WalkAct; zh: string; en: string }[] = [
    { act: 'wave', zh: '👋 挥手', en: '👋 Wave' },
    { act: 'dance', zh: '💃 跳舞', en: '💃 Dance' },
    { act: 'jump', zh: '⬆️ 跳', en: '⬆️ Jump' },
    { act: 'sit', zh: '🧘 坐地上', en: '🧘 Sit' },
  ]
  const sitHere = near !== null && walk?.freeSeats.includes(near) ? near : null

  const done = () => {
    setInteract(false)
    officeRef.current?.focusRoom('workspace')
  }

  const tiles = <SeatTiles seats={seats} seatAction={seatAction} />
  if (mode === 'tiles') return tiles

  const taken = seats.filter((s) => s.name !== null)
  const actions = seats.flatMap((s) => {
    const node = seatAction?.(s)
    return node ? [<Fragment key={s.seat}>{node}</Fragment>] : []
  })
  return (
    <div className="space-y-2">
      <div
        className={cx(
          'office-stage overflow-hidden bg-[#cfe3f1]',
          walking ? 'fixed inset-0 z-50' : 'relative h-[45vh] max-h-[440px] min-h-64 w-full rounded-xl',
        )}
      >
        <div
          ref={stageRef}
          className="absolute inset-0"
          style={{ pointerEvents: interact || walking ? 'auto' : 'none' }}
          role="img"
          aria-label={t(
            `销售部：${taken.length}/6 个座位有人${taken.length ? '，' + taken.map((s) => `${s.seat} 号 ${s.name || someone}`).join('、') : ''}`,
            `Sales room: ${taken.length}/6 seats taken${taken.length ? ' — ' + taken.map((s) => `${s.seat}: ${s.name || someone}`).join(', ') : ''}`,
          )}
        />
        <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
        {mode === 'loading' && <div className="bg-surface absolute inset-0 overflow-auto p-1">{tiles}</div>}
        {walking && (
          <WalkControls
            near={sitHere}
            panel={panel}
            setPanel={setPanel}
            line={line}
            setLine={setLine}
            onStick={(x, y) => officeRef.current?.playerStick(x, y)}
            onEmote={emote}
            onAct={doAct}
            acts={ACTS}
            onSay={say}
            onSit={() => sitHere !== null && walk?.onSit(sitHere)}
            view={view}
            onView={changeView}
            onZoom={(d) => officeRef.current?.playerZoom(d)}
            onExit={() => walk?.onExit()}
          />
        )}
        {mode === '3d' && !walking && (
          <button
            data-stage-toggle
            onClick={interact ? done : () => setInteract(true)}
            className={cx(
              'text-caption absolute right-2 bottom-2 rounded-full px-3 py-1.5 font-medium shadow',
              interact ? 'bg-brand-solid text-on-brand' : 'text-ink-900 bg-white/90',
            )}
          >
            {interact ? t('完成', 'Done') : t('👆 转动视角', '👆 Look around')}
          </button>
        )}
      </div>
      {mode === '3d' && (actions.length > 0 || (walk?.start && meId)) && (
        <div className="flex justify-center gap-2">
          {actions}
          {walk?.start && meId && (
            <button
              onClick={walk.start.onClick}
              disabled={walk.start.disabled}
              className="bg-fill text-ink-900 active:bg-fill-strong text-label h-11 rounded-lg px-4 font-medium disabled:opacity-50"
            >
              {walk.start.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const VIEW_KEY = 'rally.walkView'
function savedView(): PlayerView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'follow' ? 'follow' : 'top'
  } catch {
    return 'top'
  }
}

/** 走路时铺在舞台上的按钮：左下摇杆，右下表情 / 动作 / 说话，左上离开，下面中间「坐下」 */
function WalkControls(p: {
  near: number | null
  panel: 'emote' | 'act' | 'say' | null
  setPanel: (v: 'emote' | 'act' | 'say' | null) => void
  line: string
  setLine: (v: string) => void
  onStick: (x: number, y: number) => void
  onEmote: (e: string) => void
  onAct: (a: WalkAct) => void
  acts: { act: WalkAct; zh: string; en: string }[]
  onSay: () => void
  onSit: () => void
  onExit: () => void
  view: PlayerView
  onView: (v: PlayerView) => void
  onZoom: (dir: 1 | -1) => void
}) {
  const t = useT()
  const round = 'flex h-12 w-12 items-center justify-center rounded-full bg-white/90 text-xl shadow active:bg-white'
  const toggle = (v: 'emote' | 'act' | 'say') => p.setPanel(p.panel === v ? null : v)
  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{
        paddingTop: 'max(12px, env(safe-area-inset-top))',
        paddingBottom: 'max(16px, env(safe-area-inset-bottom))',
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <div className="flex h-full flex-col justify-between">
        <div className="flex justify-between">
          <button onClick={p.onExit} className="text-ink-900 text-label pointer-events-auto rounded-full bg-white/90 px-4 py-2 font-medium shadow">
            {t('✕ 不走了', '✕ Stop walking')}
          </button>
          <div className="pointer-events-auto flex rounded-full bg-white/90 p-1 shadow" role="group" aria-label={t('视角', 'View')}>
            {(
              [
                ['top', '🛰 上帝视角', '🛰 From above'],
                ['follow', '👀 跟着走', '👀 Behind me'],
              ] as const
            ).map(([v, zh, en]) => (
              <button
                key={v}
                onClick={() => p.onView(v)}
                aria-pressed={p.view === v}
                className={cx(
                  'text-caption rounded-full px-3 py-1.5 font-medium',
                  p.view === v ? 'bg-brand-solid text-on-brand' : 'text-ink-900',
                )}
              >
                {t(zh, en)}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex items-start justify-between">
          <span className="text-caption rounded-full bg-black/35 px-3 py-1 text-white">
            {p.view === 'top' ? t('拖画面转方向，两指缩放', 'Drag to turn, pinch to zoom') : t('拖画面转方向', 'Drag to turn')}
          </span>
          {p.view === 'top' && (
            <div className="pointer-events-auto flex flex-col gap-2">
              <button className={round} onClick={() => p.onZoom(1)} aria-label={t('拉近', 'Zoom in')}>
                ＋
              </button>
              <button className={round} onClick={() => p.onZoom(-1)} aria-label={t('拉远', 'Zoom out')}>
                －
              </button>
            </div>
          )}
        </div>
        <div className="flex-1" />

        <div className="space-y-3">
          {p.near !== null && (
            <div className="flex justify-center">
              <button onClick={p.onSit} className="bg-brand-solid text-on-brand text-label pointer-events-auto rounded-full px-5 py-3 font-semibold shadow">
                {t(`🪑 坐下（${p.near} 号）`, `🪑 Sit down (seat ${p.near})`)}
              </button>
            </div>
          )}
          {p.panel === 'emote' && (
            <div className="pointer-events-auto ml-auto grid w-fit grid-cols-4 gap-2 rounded-2xl bg-white/95 p-2 shadow">
              {WALK_EMOJIS.map((e) => (
                <button key={e} onClick={() => p.onEmote(e)} className="h-11 w-11 rounded-xl text-2xl active:bg-black/5">
                  {e}
                </button>
              ))}
            </div>
          )}
          {p.panel === 'act' && (
            <div className="pointer-events-auto ml-auto grid w-fit grid-cols-2 gap-2 rounded-2xl bg-white/95 p-2 shadow">
              {p.acts.map((a) => (
                <button key={a.act} onClick={() => p.onAct(a.act)} className="text-ink-900 text-label h-11 rounded-xl px-3 active:bg-black/5">
                  {t(a.zh, a.en)}
                </button>
              ))}
            </div>
          )}
          {p.panel === 'say' && (
            <form
              className="pointer-events-auto flex gap-2 rounded-2xl bg-white/95 p-2 shadow"
              onSubmit={(e) => {
                e.preventDefault()
                p.onSay()
              }}
            >
              <div className="min-w-0 flex-1">
                <input
                  autoFocus
                  className={inputClass}
                  value={p.line}
                  maxLength={SAY_MAX}
                  placeholder={t('说一句…', 'Say something…')}
                  onChange={(e) => p.setLine(e.target.value)}
                />
              </div>
              <button type="submit" className="bg-brand-solid text-on-brand text-label rounded-lg px-4 font-medium">
                {t('说', 'Say')}
              </button>
            </form>
          )}
          <div className="flex items-end justify-between">
            <div className="pointer-events-auto">
              <Joystick onMove={p.onStick} label={t('摇杆：推哪边就往哪边走', 'Joystick: push to walk')} />
            </div>
            <div className="pointer-events-auto flex flex-col gap-2">
              <button className={round} onClick={() => toggle('emote')} aria-label={t('表情', 'Emoji')}>
                😀
              </button>
              <button className={round} onClick={() => toggle('act')} aria-label={t('动作', 'Moves')}>
                🕺
              </button>
              <button className={round} onClick={() => toggle('say')} aria-label={t('说话', 'Say')}>
                💬
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 6 个座位格子：下载场景的时候、或者画不了 3D 的时候用 */
function SeatTiles({ seats, seatAction }: Pick<SalesStageProps, 'seats' | 'seatAction'>) {
  const t = useT()
  return (
    <div className="grid grid-cols-3 gap-2" role="list" aria-label={t('6 个座位', '6 seats')}>
      {seats.map((s) => (
        <div
          key={s.seat}
          role="listitem"
          className={cx(
            'border-line flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center',
            s.name !== null ? 'bg-brand-50' : 'bg-fill',
            s.me && 'border-brand-600',
          )}
        >
          <span className="text-ink-500 text-caption">{s.seat}</span>
          {s.name !== null ? (
            <span className="max-w-full truncate text-sm font-medium">
              {s.name || t('有人', 'Someone')}
              {s.me && t('（我）', ' (me)')}
            </span>
          ) : (
            (seatAction?.(s) ?? <span className="text-ink-300 text-sm">{t('空', 'Free')}</span>)
          )}
        </div>
      ))}
    </div>
  )
}
