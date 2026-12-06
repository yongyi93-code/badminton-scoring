import { useT } from '@/lib/i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '@/store/useApp'
import { useNav } from '@/store/useNav'
import {
  Body,
  BottomBar,
  Button,
  Card,
  Field,
  Screen,
  SectionTitle,
  Segmented,
  Stepper,
  Toggle,
  TopBar,
  cx,
  inputClass,
} from '@/components/ui'
import { PlayerRow } from '@/components/PlayerBits'
import { AddGuest } from '@/components/AddGuest'
import { nextHalfHour, todayISO } from '@/lib/format'
import { notifyAddedToSession, notifyNewSession } from '@/lib/push'
import { buildSchedule, matchInput } from '@/lib/sessionFormat'
import { progressByPlayer } from '@/lib/avatar'
import { recentVenues, venueKey } from '@/lib/venues'
import { VenueAddressLine } from '@/components/VenueAddress'
import {
  capFor,
  DEFAULT_ROTATION_PER_PLAYER,
  DEFAULT_RULES,
  DEFAULT_STREAK_CAP,
  POINTS_OPTIONS,
  type EndCondition,
  type MatchType,
  type SessionFormat,
  GUEST_PREFIX,
  type Gender,
  type GuestPlayer,
  PAIRING_MODE_HINTS,
  PAIRING_MODE_LABELS,
  type PairingMode,
} from '@/types'

/*
 * 开局分四步（规格 §C）。
 *
 * 原来是一长条表单，一屏塞满日期、球馆、赛制、配对、分数、打法、
 * 结束条件、选人 —— 每次开局都要从头滚到尾，而实际上除了「谁来了」，
 * 其余大多沿用上次。拆成四步之后每一步只问一件事，
 * 想改哪一步就点哪一步，不用一路滚过去。
 */
const STEPS: { key: string; label: [string, string] }[] = [
  { key: 'where', label: ['在哪打', 'Where'] },
  { key: 'how', label: ['怎么打', 'How'] },
  { key: 'rules', label: ['规矩', 'Rules'] },
  { key: 'who', label: ['谁来了', 'Who'] },
]

const LAST_STEP = STEPS.length - 1

export function SessionSetup() {
  const t = useT()
  const players = useApp((s) => s.players)
  const sessions = useApp((s) => s.sessions)
  const matches = useApp((s) => s.matches)
  const meId = useApp((s) => s.meId)
  const createSession = useApp((s) => s.createSession)
  const addMatches = useApp((s) => s.addMatches)
  const back = useNav((s) => s.back)
  const replace = useNav((s) => s.replace)

  const knownVenues = useMemo(() => recentVenues(sessions).slice(0, 6), [sessions])
  const lastCourts = sessions[0]?.courtCount ?? 2

  const [date, setDate] = useState(todayISO())
  /*
   * 几点的局。默认是「往后取整到下一个半点」——
   * 绝大多数时候开局就是「现在就开打」，那这一栏不用动；
   * 要约明天晚上八点的，改一下就是。
   */
  const [time, setTime] = useState(nextHalfHour())
  /*
   * 球馆**不预填**，空着。
   *
   * 原来填的是「上一场在哪打的」。可 sessions 是整个球群同步下来的 ——
   * 上一场是**谁**打的都算，于是不管谁开局，框里都躺着别人那个球馆。
   * 用户看到的就是「怎么老是 twin ark」。
   *
   * 而且这不只是碍眼：那个值是**真的会被存下去**的。手快一点直接开局，
   * 这一场就记到了一个他根本没去过的球馆名下 —— 球馆榜、球馆地址
   * 全跟着脏，而且事后没人看得出来是怎么脏的。
   *
   * 省事那一面没丢：下面那排历史球馆的小按钮一点就填上，
   * 最近去过的本来就排在最前面。区别只是**由他点，不是替他决定**。
   */
  const [venue, setVenue] = useState('')
  const [courtCount, setCourtCount] = useState(lastCourts)
  /** 人数上限，0 = 不限 */
  const [maxPlayers, setMaxPlayers] = useState(0)
  /*
   * 要不要我点头别人才进得来。默认关 —— 熟人局谁来都行，
   * 多一道手续只是添麻烦，而绝大多数局是熟人局。
   */
  const [approval, setApproval] = useState(false)
  /*
   * 私人局：不挂到全 App 的公开列表上。
   *
   * 默认不勾 —— 这个 App 接下来要做的事就是让人找得到局，所以
   * 「能被找到」是常态。和上面那个 approval 是两件事，别混：
   * approval 管「进来要不要我点头」，这个管「别人看不看得见」。
   * 一场公开但要审批的局是完全说得通的，而且多半是最常见的那种。
   */
  const [isPrivate, setPrivate] = useState(false)
  const [defaultType, setDefaultType] = useState<MatchType>('doubles')
  const [pairingMode, setPairingMode] = useState<PairingMode>('balanced')
  const [pointsToWin, setPointsToWin] = useState(DEFAULT_RULES.pointsToWin)
  const [winBy2, setWinBy2] = useState(DEFAULT_RULES.winBy2)
  const [bestOf, setBestOf] = useState<1 | 3>(DEFAULT_RULES.bestOf)
  const [showRules, setShowRules] = useState(false)
  /*
   * 开局的人自己默认就在场上。
   *
   * 球员库拿掉之后这一步不再是「从名册里勾人」，而是
   * 「你自己 + 你临时加的客人」，其余的人自己从首页点进来加入。
   */
  const [selected, setSelected] = useState<string[]>(meId ? [meId] : [])
  const [addOpen, setAddOpen] = useState(false)
  const [step, setStep] = useState(0)
  /** 开不了局的原因。理论上到不了这里，真到了得说话 */
  const [blocked, setBlocked] = useState<string | null>(null)

  const [format, setFormat] = useState<SessionFormat>('free')
  const [homeName, setHomeName] = useState('')
  const [awayName, setAwayName] = useState('')
  const [awayPlayers, setAwayPlayers] = useState<GuestPlayer[]>([])
  const [streakCap, setStreakCap] = useState(DEFAULT_STREAK_CAP)
  const [perPlayer, setPerPlayer] = useState(DEFAULT_ROTATION_PER_PLAYER)
  // 0 表示不限
  const [capMatches, setCapMatches] = useState(0)
  const [capMinutes, setCapMinutes] = useState(0)
  const [floorPerPlayer, setFloorPerPlayer] = useState(0)

  // 开局时临时新增的球员，默认就算到场 —— 不然还要多点一次很容易漏
  const mountedAt = useRef(Date.now())
  useEffect(() => {
    const fresh = players
      .filter((p) => p.createdAt >= mountedAt.current)
      .map((p) => p.id)
    if (fresh.length === 0) return
    setSelected((s) => {
      const missing = fresh.filter((id) => !s.includes(id))
      return missing.length ? [...s, ...missing] : s
    })
  }, [players])

  /* 换一步就回到顶上，不然新的一步一进来是停在上一步滚到的位置 */
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [step])

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))

  const namedAway = awayPlayers.filter((g) => g.name.trim())
  const isFriendly = format === 'friendly'
  /*
   * 开局的门槛跟着「人是陆陆续续到的」改了。
   *
   * 原来要凑够 4 个人才让开局 —— 那是名册时代的假设：开局的人替所有人
   * 勾到场，所以开局那一刻人就齐了。现在不是了：你到了球馆先开一个，
   * 别人在自己首页看到再点进来。要求先凑够 4 个，等于要求他们先到齐、
   * 再有一个人去开局，整条路就堵死了。
   *
   * 两个例外：
   *   - 轮转赛的整份赛程是开局那一刻算好的，人不齐算不出来
   *   - 友谊赛是两队对打，客队名字得先写上
   */
  /*
   * 开局要几个人。
   *
   * 全部改成「有一个人就能开」，包括轮转赛和友谊赛。
   *
   * 原来这两种要求开局那一刻人就齐：轮转赛的整份赛程是当场算好的，
   * 友谊赛要两队各够一半。想的是「算不出来就别开」，可那是把因果
   * 搞反了 —— 球局是先开出来、别人才在首页看得到、才点得进来。
   * 要求先凑够人再开局，等于要求所有人先到齐、再有一个人去开局，
   * 而他们根本没有别的地方能「到齐」。实际用下来就是这两种模式开不出局。
   *
   * 人齐之后怎么补上：
   *   轮转赛  看板上有「按现在的人重排」，一按就按当前名单生成整份赛程
   *   友谊赛  客队是手打的名字（客人不装 App，本来就只能这样），
   *           主队谁到了谁点进来
   */
  const enough = isFriendly ? namedAway.length >= 1 : selected.length >= 1
  const startHint = isFriendly
    ? enough
      ? t(`开始友谊赛（${selected.length} 打 ${namedAway.length}）`, `Start friendly (${selected.length} v ${namedAway.length})`)
      : t('先写上客队的名字 —— 客人不装 App，只能手打', 'Type the away side first — guests do not have the app')
    : enough
      ? t(`开始球局（${selected.length} 人）`, `Start session (${selected.length} players)`)
      : t('先在「我的」里选一下你是哪一位', 'Pick who you are under “Me” first')

  const chosenPlayers = useMemo(() => {
    const byId = new Map(players.map((p) => [p.id, p]))
    return selected.flatMap((id) => byId.get(id) ?? [])
  }, [players, selected])

  const genderWarning =
    defaultType === 'mixed' &&
    (() => {
      const chosen = chosenPlayers
      const males = chosen.filter((p) => p.gender === 'M').length
      const females = chosen.filter((p) => p.gender === 'F').length
      const unknown = chosen.filter((p) => p.gender === '-').length
      if (unknown > 0) return t(`有 ${unknown} 人没填性别，混双排场会跳过他们`, `${unknown} players have no gender set — mixed doubles will skip them`)
      if (males < 2 || females < 2) return t('混双需要至少 2 男 2 女', 'Mixed doubles needs at least 2 men and 2 women')
      return null
    })()

  // 轮转赛的赛程预览：人一勾就重算，让人开局前就知道要打多少场
  /** 配对的实力平衡看 MMR，用所有球局的战绩算 */
  const mmrById = useMemo(() => {
    const map = new Map<string, number>()
    for (const [id, prog] of progressByPlayer(matches)) map.set(id, prog.mmr)
    return map
  }, [matches])

  const preview = useMemo(() => {
    if (format !== 'rotation') return null
    return buildSchedule({
      attending: chosenPlayers,
      courtCount,
      type: defaultType,
      perPlayer,
      mmrById,
      pairingMode,
    })
  }, [format, chosenPlayers, courtCount, defaultType, perPlayer, mmrById, pairingMode])

  function start() {
    const endCondition: EndCondition = {}
    if (capMatches > 0) endCondition.totalMatches = capMatches
    if (capMinutes > 0) endCondition.durationMinutes = capMinutes
    if (floorPerPlayer > 0) endCondition.perPlayerMatches = floorPerPlayer

    const session = createSession({
      date,
      time,
      venue,
      courtCount,
      playerIds: selected,
      maxPlayers: maxPlayers > 0 ? maxPlayers : undefined,
      approval: approval || undefined,
      private: isPrivate || undefined,
      createdBy: meId ?? undefined,
      defaultType,
      rules: { pointsToWin, winBy2, bestOf, cap: capFor(pointsToWin) },
      format,
      endCondition: Object.keys(endCondition).length ? endCondition : undefined,
      kingStreakCap: format === 'king' ? streakCap : undefined,
      rotationPerPlayer: format === 'rotation' ? perPlayer : undefined,
      pairingMode,
      friendly: isFriendly
        ? {
            homeName: homeName.trim() || t('主队', 'Home'),
            awayName: awayName.trim() || t('客队', 'Away'),
            // 没填名字的那几行直接丢掉，别把空名字带进球局
            awayPlayers: namedAway.map((g) => ({ ...g, name: g.name.trim() })),
          }
        : undefined,
    })

    /*
     * 开不了：已经在某一场进行中的球局里。
     *
     * 走到这一屏之前界面上就该拦住（三个入口都判了），所以这里理论上
     * 到不了 —— 但「理论上到不了」和「到了什么都不说」是两回事：
     * 真到了的话，按下「开始」一点反应都没有，人只会以为 App 卡了。
     */
    if (!session) {
      setBlocked(
        t(
          '你还在一场球局里 —— 先把那一场结束或者退出，才能开新的。',
          'You are still in a session — end it or leave first.',
        ),
      )
      return
    }

    // 开局提醒：群里其他人手机上弹一条。推不出去不影响开局，见 notifyNewSession
    void notifyNewSession(session)
    /*
     * 开局时直接勾进来的球群成员（有账号、不是我自己）：各通知一声
     * 「你被加进了球局」。没装 App 的客人没有手机可通知，跳过。
     */
    void notifyAddedToSession(
      session.id,
      session.playerIds.filter(
        (id) => id !== meId && !!useApp.getState().players.find((p) => p.id === id)?.ownerId,
      ),
    )

    /*
     * 轮转赛开局就把整份赛程写成排队中的比赛，之后「排下一场」直接顶上去。
     *
     * 人还不够一场的时候排不出来，那就先不排 —— 球局照开，
     * 等人到齐了在看板上按「按现在的人重排」。
     * buildSchedule 人不够时返回空，所以这里不用额外判断。
     */
    if (format === 'rotation') {
      const schedule = buildSchedule({
        attending: chosenPlayers,
        courtCount,
        type: defaultType,
        perPlayer,
        mmrById,
        pairingMode,
      })
      if (schedule.pairings.length) {
        addMatches(
          schedule.pairings.map((p) => matchInput(p, session.id, null)),
        )
      }
    }

    replace({ name: 'board', sessionId: session.id })
  }

  return (
    <Screen>
      <TopBar
        title={t('开新球局', 'New session')}
        subtitle={t(
          `第 ${step + 1} 步，共 ${STEPS.length} 步 · ${t(...STEPS[step].label)}`,
          `Step ${step + 1} of ${STEPS.length} · ${t(...STEPS[step].label)}`,
        )}
        /* 返回先退一步，退到头了才离开这个流程 */
        onBack={step > 0 ? () => setStep(step - 1) : back}
      />

      {/* 四步都点得动 —— 只想改个场地数的时候不用一路「下一步」过去 */}
      <nav aria-label={t('开局步骤', 'Setup steps')} className="flex gap-1.5 px-5 pb-3">
        {STEPS.map((s, i) => (
          <button
            key={s.key}
            onClick={() => setStep(i)}
            aria-current={i === step ? 'step' : undefined}
            className={cx(
              'flex-1 rounded-lg border py-1.5 text-caption transition-colors',
              i === step
                ? 'border-brand-solid bg-brand-solid text-on-brand font-semibold'
                : i < step
                  ? 'border-brand-500/40 bg-brand-50 text-brand-600'
                  : 'border-line bg-surface text-ink-500',
            )}
          >
            {t(...s.label)}
          </button>
        ))}
      </nav>

      <Body>
        {step === 0 && (
        <Card className="space-y-4">
          {/*
            日期和时间并排：球局在首页对所有人公开，别人要靠这两栏决定去不去。
            光有「9 月 10 号 · 城中」是决定不了的，八点的局和十点的局是两回事。
          */}
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('日期', 'Date')}>
              <input
                type="date"
                className={inputClass}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
            <Field label={t('几点开打', 'Start time')}>
              <input
                type="time"
                className={inputClass}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </Field>
          </div>
          <Field label={t('场地数', 'Courts')}>
            <Stepper value={courtCount} onChange={setCourtCount} min={1} max={8} />
          </Field>

          {/*
            人数上限。默认不限 —— 大多数时候没人在乎，而一个默认就卡着的
            上限只会让人到了球馆才发现加不进来。
            给一个「按场地算」的快捷值：每片场 4 个人是双打排满的数。
          */}
          <Field
            label={t('人数上限', 'Player limit')}
            hint={
              maxPlayers > 0
                ? t(
                    `满 ${maxPlayers} 人之后别人就加不进来了，随时可以改`,
                    `Nobody can join past ${maxPlayers}. You can change it any time.`,
                  )
                : t(
                    '不限：谁都能加进来。场地订死了、钱要 AA 的话，设一个上限',
                    'No limit — anyone can join. Set one if courts are booked or you split the cost.',
                  )
            }
          >
            <div className="flex items-center gap-3">
              <Stepper
                value={maxPlayers}
                onChange={setMaxPlayers}
                min={0}
                max={40}
                step={1}
              />
              <span className="text-ink-500 text-label">
                {maxPlayers > 0 ? t(`${maxPlayers} 人`, `${maxPlayers} max`) : t('不限', 'No limit')}
              </span>
              {maxPlayers !== courtCount * 4 && (
                <button
                  className="text-brand-600 ml-auto text-xs"
                  onClick={() => setMaxPlayers(courtCount * 4)}
                >
                  {t(`按场地算（${courtCount * 4} 人）`, `Fit the courts (${courtCount * 4})`)}
                </button>
              )}
            </div>
          </Field>

          {/*
            审批制。
            球局是全马来西亚都看得见的，有几种局开局的人得挑人 ——
            固定班底的周三局、水平差太多会打得难受的强手局、
            已经跟场馆报了人数的局。挑不了人，他就干脆不在这儿开了。
            但这是少数，所以默认关着。
          */}
          <Field
            label={t('谁能进', 'Who can join')}
            hint={
              approval
                ? t(
                    '别人点了「申请加入」之后进一个队列，你在看板上一个一个放行',
                    'Requests land in a queue on your session board and you let people in one by one',
                  )
                : t(
                    '谁点加入谁就进来。开局之后随时改得动',
                    'Anyone who taps join is in. You can change this later.',
                  )
            }
          >
            <Toggle
              checked={approval}
              onChange={setApproval}
              label={t('要我通过才能加入', 'I approve each person')}
            />
          </Field>

          {/*
            看不看得见。

            默认公开：这个 App 的下一步就是让人找得到局，而一场没人
            找得到的局等于没开。勾一下能收回来 —— 朋友之间约的、
            公司包场的，那些不该出现在陌生人的列表里。

            **公开出去的到底是什么，要在这儿说全**，不能只写在代码里：
            球馆、时间、人数、谁开的，**还有球群邀请码** —— 最后那样
            是别人点得动「我要来」的前提，也意味着看到这场局的人
            拿得到进你球群的门牌号。比分、名单、聊天一样都不出去。
          */}
          <Field
            label={t('谁看得见', 'Who can see it')}
            hint={
              isPrivate
                ? t(
                    '只有你球群里的人看得到这一场',
                    'Only people already in your club can see this one',
                  )
                : t(
                    '装了 App 的人都能在「加入球局」里看到：球馆、时间、几个人、谁开的，以及进你球群的邀请码',
                    'Anyone with the app sees it under Join: venue, time, headcount, who started it — and the code to get into your club',
                  )
            }
          >
            <Toggle
              checked={isPrivate}
              onChange={setPrivate}
              label={t('私人局，不公开', 'Private — do not list it')}
            />
          </Field>

          <Field
            label={t('球馆', 'Venue')}
            hint={t('排行榜可以按球馆分开看，所以同一个场馆尽量用同一个名字', 'The leaderboard can be filtered by venue, so spell the same place the same way')}
          >
            {/*
              提示语里不拿真实球馆当例子。
              原来英文那句写的是 "e.g. Twin Ark" —— 那是这个球群自己的
              场地，漏进了一句所有人都会看到的话里。
            */}
            <input
              className={inputClass}
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder={t('球馆名字', 'Venue name')}
            />
            {knownVenues.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {knownVenues.map((v) => (
                  <button
                    key={v}
                    onClick={() => setVenue(v)}
                    className={
                      venueKey(venue) === venueKey(v)
                        ? "rounded-full border border-brand-600 bg-brand-100 px-3 py-1.5 text-xs text-brand-600"
                        : "rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-ink-700 active:bg-fill"
                    }
                  >
                    {v}
                  </button>
                ))}
              </div>
            )}
          </Field>

          {/*
            地址摆在球馆那一格底下，而不是格子里面 —— 格子里的那句
            提示（「同一个场馆尽量用同一个名字」）说的是名字，得紧挨着
            输入框，不该被地址挤到下面去。

            这一步才是填地址最该出现的地方：球友是在你开完局之后才看到
            这个局的，地址得在那之前就有。等他们点进来再问「在哪」，
            这个功能就白做了。
          */}
          <VenueAddressLine venue={venue} />
        </Card>
        )}

        {step === 2 && (
        <Card className="space-y-4">
          <Field label={t('默认赛制', 'Default format')} hint={t('自动排场时用这个，单场也可以临时改', 'Used when auto-arranging; a single match can still be changed')}>
            <Segmented
              value={defaultType}
              onChange={setDefaultType}
              options={[
                { value: 'doubles', label: t('双打', 'Doubles') },
                { value: 'singles', label: t('单打', 'Singles') },
                { value: 'mixed', label: t('混双', 'Mixed') },
              ]}
            />
          </Field>

          <Field label={t('怎么配对', 'Pairing')} hint={t(...PAIRING_MODE_HINTS[pairingMode])}>
            <Segmented
              value={pairingMode}
              onChange={setPairingMode}
              options={(
                Object.keys(PAIRING_MODE_LABELS) as PairingMode[]
              ).map((m) => ({ value: m, label: t(...PAIRING_MODE_LABELS[m]) }))}
            />
          </Field>

          <Field
            label={t('每局分数', 'Points per game')}
            hint={
              winBy2
                ? t(`${pointsToWin - 1} 平后要净胜 2 分，${capFor(pointsToWin)} 分封顶`, `From ${pointsToWin - 1} all you must lead by 2, capped at ${capFor(pointsToWin)}`)
                : t(`先到 ${pointsToWin} 分即胜`, `First to ${pointsToWin} wins`)
            }
          >
            <Segmented
              value={String(pointsToWin)}
              onChange={(v) => setPointsToWin(Number(v))}
              options={POINTS_OPTIONS.map((p) => ({
                value: String(p),
                label: t(`${p} 分`, `${p}`),
              }))}
            />
          </Field>

          <button
            onClick={() => setShowRules((v) => !v)}
            className="text-sm text-ink-500 underline decoration-line underline-offset-4"
          >
            {showRules ? t('收起更多规则', 'Hide more rules') : t(`更多规则：${winBy2 ? '净胜2' : '不用净胜2'}${bestOf === 3 ? '·三局两胜' : '·一局定胜负'}`, `More rules: ${winBy2 ? 'win by 2' : 'no win-by-2'} · ${bestOf === 3 ? 'best of 3' : 'single game'}`)}
          </button>

          {showRules && (
            <div className="space-y-4 rounded-xl border border-line bg-fill/50 p-3">
              <Toggle
                checked={winBy2}
                onChange={setWinBy2}
                label={t(`打到 ${pointsToWin - 1} 平后要净胜 2 分`, `From ${pointsToWin - 1} all, win by 2`)}
              />
              <Field label={t('局数', 'Games')}>
                <Segmented
                  value={String(bestOf)}
                  onChange={(v) => setBestOf(Number(v) as 1 | 3)}
                  options={[
                    { value: '1', label: t('一局定胜负', 'Single game') },
                    { value: '3', label: t('三局两胜', 'Best of 3') },
                  ]}
                />
              </Field>
            </div>
          )}
        </Card>
        )}

        {step === 1 && (
        <Card className="space-y-4">
          <Field label={t('打法模式', 'Play mode')}>
            <Segmented
              value={format}
              onChange={setFormat}
              options={[
                { value: 'free', label: t('自由', 'Free') },
                { value: 'king', label: t('车轮赛', 'King') },
                { value: 'rotation', label: t('轮转赛', 'Robin') },
                { value: 'friendly', label: t('友谊赛', 'Friendly') },
              ]}
            />
          </Field>

          <p className="text-sm leading-relaxed text-ink-500">
            {format === 'free' &&
              t('照顾公平自动配对，边打边排。想打多久打多久，也可以在下面设个上限。', 'Fair auto-pairing, arranged as you go. Play as long as you like, or set a limit below.')}
            {format === 'king' &&
              t('打上打落：赢的两人留在场上，输的两人下场排到队尾，队头两人组队上来挑战。', 'Winners stay on, losers go to the back of the queue, and the next two up take the court.')}
            {format === 'rotation' &&
              t('开局就把整份赛程排好，每人场数均等、搭档尽量不重复，打完自动结算。', 'The whole schedule is drawn up front — equal matches each, partners rarely repeat, results settle automatically.')}
            {format === 'friendly' &&
              t('两个俱乐部对打：每一场都是主队 vs 客队，客队球员只在这场输名字，不进球员名单。成绩单独记，不算进 MMR 和累计排行榜。', 'Two clubs play each other. Every match is home vs away; away players are typed in for this session only and never join your roster. Results are kept separately and do not count towards MMR or the all-time leaderboard.')}
          </p>

          {format === 'friendly' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('主队（我们）', 'Home (us)')}>
                  <input
                    className={inputClass}
                    value={homeName}
                    onChange={(e) => setHomeName(e.target.value)}
                    placeholder={t('例如 城中羽队', 'e.g. Twin Ark Club')}
                  />
                </Field>
                <Field label={t('客队（对手）', 'Away (them)')}>
                  <input
                    className={inputClass}
                    value={awayName}
                    onChange={(e) => setAwayName(e.target.value)}
                    placeholder={t('例如 北区羽会', 'e.g. Northside Club')}
                  />
                </Field>
              </div>

              <Field
                label={t(`客队球员（${awayPlayers.length} 人）`, `Away players (${awayPlayers.length})`)}
                hint={t('打对方球员的名字，一行一个。他们只属于这场球局，不会进你的球员名单，也不会上排行榜', 'Type their names, one each. They belong to this session only — never added to your roster and never on the leaderboard')}
              >
                <div className="space-y-2">
                  {awayPlayers.map((g, i) => (
                    <div key={g.id} className="flex items-center gap-2">
                      <input
                        className={inputClass}
                        value={g.name}
                        onChange={(e) =>
                          setAwayPlayers((xs) =>
                            xs.map((x, j) =>
                              j === i ? { ...x, name: e.target.value } : x,
                            ),
                          )
                        }
                        placeholder={t(`客队球员 ${i + 1}`, `Away player ${i + 1}`)}
                      />
                      <Segmented
                        value={g.gender}
                        onChange={(v: Gender) =>
                          setAwayPlayers((xs) =>
                            xs.map((x, j) => (j === i ? { ...x, gender: v } : x)),
                          )
                        }
                        options={[
                          { value: 'M', label: t('男', 'M') },
                          { value: 'F', label: t('女', 'F') },
                        ]}
                      />
                      <button
                        onClick={() =>
                          setAwayPlayers((xs) => xs.filter((_, j) => j !== i))
                        }
                        aria-label={t('删掉这个客队球员', 'Remove this away player')}
                        className="shrink-0 rounded-lg border border-line px-2.5 py-2 text-ink-500 active:bg-fill"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <Button
                    variant="ghost"
                    onClick={() =>
                      setAwayPlayers((xs) => [
                        ...xs,
                        {
                          id: GUEST_PREFIX + Math.random().toString(36).slice(2),
                          name: '',
                          gender: 'M' as Gender,
                        },
                      ])
                    }
                  >
                    {t('+ 加一个客队球员', '+ Add away player')}
                  </Button>
                </div>
              </Field>
            </>
          )}

          {format === 'king' && (
            <Field
              label={t('连胜上限', 'Streak cap')}
              hint={
                streakCap === 0
                  ? t('不限：赢到底才下场。强弱差距大时会有人整晚打不到几场', 'No cap: winners stay until they lose. With a big skill gap some people barely get on')
                  : t(`连赢 ${streakCap} 场就强制下场休息，防止高手组合霸场一整晚`, `After ${streakCap} straight wins they must sit out, so one strong pair cannot hog the court all night`)
              }
            >
              <Stepper
                value={streakCap}
                onChange={setStreakCap}
                min={0}
                max={10}
                suffix={streakCap === 0 ? t('（不限）', '(no cap)') : t('连胜', 'wins')}
              />
            </Field>
          )}

          {format === 'rotation' && (
            <>
              <Field label={t('每人打几场', 'Matches each')}>
                <Stepper
                  value={perPlayer}
                  onChange={setPerPlayer}
                  min={1}
                  max={20}
                  suffix={t('场', 'matches')}
                />
              </Field>
            </>
          )}

          <div className="space-y-3 border-t border-line pt-3">
            <p className="text-sm text-ink-700">
              {t('结束条件', 'When to stop')}
              <span className="ml-1 text-xs text-ink-500">
                {t('（留 0 = 不限；到点只提示，不会自动结束）', '(0 means no limit; you get a nudge, nothing stops by itself)')}
              </span>
            </p>
            {format !== 'rotation' && (
              <Field label={t('打满几场', 'Total matches')}>
                <Stepper
                  value={capMatches}
                  onChange={setCapMatches}
                  min={0}
                  max={60}
                  suffix={capMatches === 0 ? t('（不限）', '(none)') : t('场', 'matches')}
                />
              </Field>
            )}
            <Field label={t('打多久', 'For how long')} hint={t('按小时租场的话填这个，看板会显示还够打几场', 'Fill this if the court is booked by the hour — the board shows how many matches still fit')}>
              <Stepper
                value={capMinutes}
                onChange={setCapMinutes}
                min={0}
                max={360}
                step={30}
                suffix={capMinutes === 0 ? t('（不限）', '(none)') : t('分钟', 'min')}
              />
            </Field>
            <Field label={t('每人至少打', 'Minimum each')}>
              <Stepper
                value={floorPerPlayer}
                onChange={setFloorPerPlayer}
                min={0}
                max={20}
                suffix={floorPerPlayer === 0 ? t('（不限）', '(none)') : t('场', 'matches')}
              />
            </Field>
          </div>
        </Card>
        )}

        {step === LAST_STEP && (
        <>
        {/*
          赛程预览挪到这一步来了 —— 它算的是「这些人 × 这些场地要打几场」，
          放在选人的旁边才会随着勾选实时变。留在「怎么打」那一步的话，
          人还没选，它永远是一句「先去勾人」。
        */}
        {format === 'rotation' && (
          <div className="rounded-xl border border-line bg-fill/50 px-3.5 py-3">
            {preview && preview.pairings.length > 0 ? (
              <>
                <p className="text-sm">
                  <span className="text-ink-700">
                    {t(`${selected.length} 人 · ${courtCount} 片场 · `, `${selected.length} players · ${courtCount} courts · `)}
                  </span>
                  <span className="font-semibold text-brand-600">
                    {t(`共 ${preview.pairings.length} 场`, `${preview.pairings.length} matches`)}
                  </span>
                </p>
                <p className="mt-1 text-xs text-ink-500">
                  {preview.perPlayerMin === preview.perPlayerMax
                    ? t(`每人正好 ${preview.perPlayerMin} 场`, `exactly ${preview.perPlayerMin} each`)
                    : t(`每人 ${preview.perPlayerMin}–${preview.perPlayerMax} 场`, `${preview.perPlayerMin}–${preview.perPlayerMax} each`)}
                  {preview.matchesPerRound > 1 &&
                    t(` · 每轮同时开 ${preview.matchesPerRound} 片场`, ` · ${preview.matchesPerRound} courts per round`)}
                </p>
              </>
            ) : (
              <p className="text-sm text-ink-500">
                {preview?.reason ?? t('把人加进来，这里就会算出要打几场', 'Tick who is here and the schedule shows up')}
              </p>
            )}
          </div>
        )}

        <SectionTitle
          right={
            <button className="text-brand-600 text-xs" onClick={() => setAddOpen(true)}>
              {t('+ 加人', '+ Add')}
            </button>
          }
        >
          {t(`场上（${selected.length} 人）`, `On court (${selected.length})`)}
        </SectionTitle>

        {/*
          这一步不再是「从名册里勾人」。装了 App 的球友会在首页看到
          你开了局，自己点进来加入 —— 所以这里只列已经在场上的人，
          你要做的只是把没装 App 的那一两个加进来。
        */}
        <p className="text-ink-500 -mt-1 text-caption">
          {t(
            '装了 App 的球友可以自己从首页点进来；你也可以在「+ 加人」里直接把球群里的人加进来，不用等他们。',
            'People with the app can join from their home screen — or tap “+ Add” to put club members straight in without waiting for them.',
          )}
        </p>

        {selected.length === 0 ? (
          <Card className="text-center">
            <p className="text-ink-700">
              {meId
                ? t('场上还没有人', 'Nobody on court yet')
                : t('先在「我的」里选一下你是哪一位', 'Pick who you are under “Me” first')}
            </p>
            <Button variant="primary" className="mt-3" onClick={() => setAddOpen(true)}>
              {t('加一个人', 'Add someone')}
            </Button>
          </Card>
        ) : (
          <div className="space-y-2">
            {chosenPlayers.map((p) => (
              <PlayerRow
                key={p.id}
                player={p}
                right={
                  p.id === meId ? (
                    <span className="text-ink-500 shrink-0 text-caption">
                      {t('你', 'You')}
                    </span>
                  ) : (
                    <button
                      onClick={() => toggle(p.id)}
                      aria-label={t('移出场上', 'Remove')}
                      className="text-ink-500 flex size-11 shrink-0 items-center justify-center text-lg"
                    >
                      ×
                    </button>
                  )
                }
              />
            ))}
          </div>
        )}
        </>
        )}
      </Body>

      <BottomBar>
        {step === LAST_STEP ? (
          <>
            {genderWarning && (
              <p className="text-warning-600 mb-2 text-center text-caption">{genderWarning}</p>
            )}
            {blocked && (
              <p className="text-danger-600 mb-2 text-center text-caption">{blocked}</p>
            )}
            <Button variant="primary" size="lg" block disabled={!enough} onClick={start}>
              {startHint}
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            size="lg"
            block
            onClick={() => setStep(step + 1)}
          >
            {t(`下一步：${t(...STEPS[step + 1].label)}`, `Next: ${t(...STEPS[step + 1].label)}`)}
          </Button>
        )}
      </BottomBar>

      {/* 开局这一步，开的人就是开局的人：球群里有账号的人也能直接勾进来 */}
      <AddGuest
        open={addOpen}
        onClose={() => setAddOpen(false)}
        exclude={selected}
        members
        onPick={(id) => setSelected((cur) => (cur.includes(id) ? cur : [...cur, id]))}
      />
    </Screen>
  )
}
