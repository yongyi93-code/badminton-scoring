import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { Body, Button, Card, EmptyState, Pill, Screen, SectionTitle, Toast, TopBar, cx, inputClass } from '@/components/ui'
import { SalesStage } from '@/components/SalesStage'
import {
  ageText,
  apptAtMs,
  apptDefault,
  takenText,
  exportFileName,
  exportRows,
  followDay,
  poolGrew,
  resultLabel,
  SalesError,
  salesCall,
  salesErrorText,
  statusLabel,
  telHref,
  type MineItem,
  type OfficeItem,
  type Result,
  type RoomData,
} from '@/lib/sales'
import { useVisiblePoll } from '@/lib/useVisiblePoll'
import { beep, isMuted, setMuted, unlockAudio } from '@/lib/salesBeep'
import { downloadXlsx } from '@/lib/xlsx'
import { signOut, useAuth } from '@/store/useAuth'
import { PartTimeEnded } from '@/screens/PartTime'

/* ------------------------------------------------------------------ *
 * 销售室
 *
 * 上面是舞台（3D 办公室，见 SalesStage；画不了就是 6 个座位格子），
 * 坐下之后下面才有「我的顾客」和池子。池子只显示还有几个：点「拿一个」
 * 由系统发（Meta 新来的先）。号码只在「我的顾客」里出现（服务端也只在坐着的时候给）。
 * 拿过的号码放回池之后还留在「我的顾客」里，可以继续报结果；
 * 别的 agent 约到了（APPT）就变黄色，不能再报。坐着可以把号码下载成 Excel。
 * 站起来之后手上还有的顾客照样列出来（没有号码），可以报结果、放回池子。
 * 池子里来了新顾客「叮」一声（碰过页面之后才响；可以静音，记在这台机器上）。
 * ------------------------------------------------------------------ */

const POLL_MS = 10_000
const RESULTS: Result[] = ['npu', 'followup', 'appt', 'not_interested', 'others']

/**
 * standalone：part time 登录进来的（整个 App 只有这一屏）——没有返回，右上角是退出；
 * link 过期 / 被移出就换成说明那一屏。
 */
export function SalesRoom({ officeId, standalone = false }: { officeId: string; standalone?: boolean }) {
  const t = useT()
  const back = useNav((s) => s.back)
  const replace = useNav((s) => s.replace)
  const [room, setRoom] = useState<RoomData | null>(null)
  const [others, setOthers] = useState<OfficeItem[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [muted, setMutedState] = useState(isMuted)
  /* part time：link 过期 / 被移出了 */
  const [ended, setEnded] = useState<string | null>(null)
  /* 在办公室里走来走去（舞台铺满屏幕）；walkFrom：从几号座位站起来的 */
  const [walking, setWalking] = useState(false)
  const [walkFrom, setWalkFrom] = useState<number | null>(null)
  const myId = useAuth().session?.user.id ?? null
  /* 上一轮池子里有几个（null = 还没坐着读过，第一轮不响） */
  const poolSeen = useRef<number | null>(null)

  /* 这一轮之后有没有碰过屏幕：poll 带上 active，服务端靠它判断 idle */
  const touched = useRef(false)
  const seated = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    const mark = () => {
      touched.current = true
      unlockAudio()
    }
    window.addEventListener('pointerdown', mark, true)
    window.addEventListener('keydown', mark, true)
    window.addEventListener('touchstart', mark, true)
    window.addEventListener('scroll', mark, true)
    return () => {
      alive.current = false
      window.removeEventListener('pointerdown', mark, true)
      window.removeEventListener('keydown', mark, true)
      window.removeEventListener('touchstart', mark, true)
      window.removeEventListener('scroll', mark, true)
      /* 离开这一屏就站起来（尽力而为，失败不管） */
      if (seated.current) void salesCall('stand', {}).catch(() => {})
    }
  }, [])

  const fail = useCallback(
    (e: unknown) => {
      const code = e instanceof SalesError ? e.code : 'network'
      if (standalone && (code === 'expired' || code === 'not-member' || code === 'auth')) {
        setEnded(code)
        return
      }
      setMsg(salesErrorText(code))
      if (code === 'not-member' || code === 'expired') replace({ name: 'offices' })
    },
    [replace, standalone],
  )

  /*
   * 每次要换画面（一轮轮询、一个动作）都领一个号；回来的时候号已经不是最新的，
   * 就不用它 —— 不然点了「拿」之后，一轮早就发出去的轮询晚到，会把画面盖回点之前的样子。
   */
  const seq = useRef(0)

  const applyRoom = useCallback((r: RoomData) => {
    seated.current = r.mySeat !== null
    if (r.mySeat === null) poolSeen.current = null
    else {
      if (poolGrew(poolSeen.current, r.poolCount)) beep()
      poolSeen.current = r.poolCount
    }
    setRoom(r)
  }, [])

  const load = useCallback(async () => {
    const active = touched.current
    touched.current = false
    const mine = ++seq.current
    try {
      const r = await salesCall<RoomData>('room', { officeId, active })
      if (!alive.current || mine !== seq.current) return
      applyRoom(r)
    } catch (e) {
      if (alive.current && mine === seq.current) fail(e)
    }
  }, [officeId, fail, applyRoom])

  useVisiblePoll(() => void load(), POLL_MS)

  /**
   * 做一个动作：画面先照着「会成功」改（optimistic），再叫服务端；
   * 服务端连新的 room 一起回（withRoom），一趟来回就是最终的样子。
   * 失败（或者旧服务端没带 room）就再读一次 room，画面回到真的样子。
   */
  const act = useCallback(
    async (action: string, body: Record<string, unknown>, optimistic?: (r: RoomData) => RoomData) => {
      const mine = ++seq.current
      touched.current = false
      if (optimistic) setRoom((prev) => (prev ? optimistic(prev) : prev))
      setBusy(true)
      let fresh: RoomData | undefined
      try {
        fresh = (await salesCall<{ room?: RoomData }>(action, { ...body, officeId, withRoom: true })).room
      } catch (e) {
        if (alive.current) fail(e)
      } finally {
        if (alive.current) setBusy(false)
      }
      if (!alive.current) return
      if (fresh && mine === seq.current) applyRoom(fresh)
      else if (!fresh) await load()
    },
    [officeId, fail, applyRoom, load],
  )

  const sit = (seat: number) => act('sit', { seat })
  /* 站起来：让出座位（别人可以坐），人物从椅子后面开始走 */
  const standUp = () => {
    const from = room?.mySeat ?? null
    setWalkFrom(from)
    setWalking(true)
    void act('stand', {}, (r) => ({
      ...r,
      mySeat: null,
      poolCount: 0,
      seats: r.seats.map((s) => (s.me ? { ...s, name: null, me: false } : s)),
    }))
  }
  /* 走到空座位旁边点「坐下」 */
  const sitFromWalk = (seat: number) => {
    setWalking(false)
    void sit(seat)
  }
  /* 拿一个：系统发哪条服务端说了算，画面只先把池子的数减一 */
  const claim = () => act('claim', {}, (r) => ({ ...r, poolCount: Math.max(0, r.poolCount - 1) }))
  /* 放回池：还留在「我的顾客」里（拿过的照样能跟进），只是不在手上了 */
  const release = (leadId: string) =>
    act('release', { leadId }, (r) => ({
      ...r,
      mine: r.mine.map((m) => (m.id === leadId ? { ...m, status: 'back' as const, until: null } : m)),
    }))
  /* 下载 Excel：先叫服务端登记（谁下载了哪些），成功了才在手机上生成文件 */
  const download = async (items: MineItem[]) => {
    const withPhone = items.filter((m) => m.phone)
    if (withPhone.length === 0) return
    try {
      await salesCall('export', { officeId, leadIds: withPhone.map((m) => m.id) })
      downloadXlsx(exportRows(withPhone), exportFileName(Date.now(), items.length === 1 ? withPhone[0] : undefined), 'Leads')
    } catch (e) {
      if (alive.current) fail(e)
    }
  }
  /*
   * 点了号码 → 去拨号，App 跑到后台、没有心跳：先叫服务端把座位留着（45 分钟）。
   * 不等它回来（拨号不能卡住）；失败也不管，最坏就是照平常规则 2 分钟后让座。
   * 这一下点击不算「人回来了」：不然下一轮轮询带 active，服务端就把保留清掉了。
   */
  const startCall = (leadId: string) => {
    touched.current = false
    void salesCall('call', { officeId, leadId }).catch(() => {})
  }
  const report = (lead: MineItem, body: Record<string, unknown>) =>
    act('result', { ...body, leadId: lead.id }, (r) => ({
      ...r,
      mine: r.mine.map((m) => (m.id === lead.id ? { ...m, result: body.result as Result } : m)),
    }))

  /* 满座时：列出我的其他办公室，换一间坐 */
  const seatsFull = !!room && room.mySeat === null && room.seats.every((s) => s.name !== null)
  useEffect(() => {
    if (!seatsFull) return
    void salesCall<{ offices: OfficeItem[] }>('offices', {})
      .then((r) => alive.current && setOthers(r.offices.filter((o) => o.id !== officeId && o.role === 'agent')))
      .catch(() => {})
  }, [seatsFull, officeId])

  const firstFree = room?.seats.find((s) => s.name === null)?.seat ?? null
  const mine = room?.mine ?? []

  if (ended) return <PartTimeEnded code={ended === 'auth' ? 'expired' : ended} />

  return (
    <Screen>
      <TopBar
        title={t('销售部', 'Sales room')}
        onBack={standalone ? undefined : back}
        right={
          standalone ? (
            <Button size="sm" variant="tertiary" onClick={() => void signOut()}>
              {t('退出', 'Sign out')}
            </Button>
          ) : undefined
        }
      />
      <Body className="space-y-4">
        {!room ? (
          <p className="text-ink-500 text-sm">{t('读取中…', 'Loading…')}</p>
        ) : (
          <>
            <SalesStage
              seats={room.seats}
              scene={room.scene}
              legacyFull={room.legacyFull === true}
              walk={{
                officeId,
                me: myId ? { id: myId, name: room.myName ?? '' } : null,
                active: walking,
                startSeat: walkFrom,
                freeSeats: room.seats.filter((s) => s.name === null).map((s) => s.seat),
                start:
                  room.mySeat !== null
                    ? { label: t('🚶 站起来', '🚶 Stand up'), onClick: standUp, disabled: busy }
                    : { label: t('🚶 走走', '🚶 Walk around'), onClick: () => (setWalkFrom(null), setWalking(true)), disabled: busy },
                onSit: sitFromWalk,
                onExit: () => setWalking(false),
              }}
              seatAction={(s) =>
                room.mySeat === null && s.seat === firstFree ? (
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => sit(s.seat)}>
                    {t('去销售部', 'Take a seat')}
                  </Button>
                ) : undefined
              }
            />

            {seatsFull && (
              <Card className="space-y-2">
                <p className="font-medium">{t('坐满了', 'Full')}</p>
                {others.length > 0 ? (
                  <>
                    <p className="text-ink-500 text-sm">{t('你的其他办公室', 'Your other offices')}</p>
                    {others.map((o) => (
                      <Button key={o.id} block onClick={() => replace({ name: 'salesRoom', officeId: o.id })}>
                        {o.name || t('办公室', 'Office')}
                      </Button>
                    ))}
                  </>
                ) : (
                  <p className="text-ink-500 text-sm">{t('等有人站起来', 'Wait for someone to stand up')}</p>
                )}
              </Card>
            )}

            {room.mySeat === null && mine.length > 0 && (
              <>
                <Reminders room={room} />
                <div className="flex items-center justify-between gap-2">
                  <SectionTitle>{t(`我的顾客 ${room.heldCount}/${room.maxHeld}`, `My customers ${room.heldCount}/${room.maxHeld}`)}</SectionTitle>
                  {mine.some((m) => m.phone) && (
                    <Button size="sm" variant="tertiary" disabled={busy} onClick={() => void download(mine)}>
                      {t('⬇️ 下载全部', '⬇️ Download all')}
                    </Button>
                  )}
                </div>
                <p className="text-ink-500 text-sm">{t('坐下才能拿新号码', 'Take a seat to get new numbers')}</p>
                {mine.map((m) => (
                  <MineCard
                    key={m.id}
                    lead={m}
                    busy={busy}
                    onRelease={() => release(m.id)}
                    onReport={(b) => report(m, b)}
                    onCall={() => startCall(m.id)}
                    onDownload={() => void download([m])}
                  />
                ))}
              </>
            )}

            {room.mySeat !== null && (
              <>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="tertiary"
                    onClick={() => {
                      setMuted(!muted)
                      setMutedState(!muted)
                    }}
                  >
                    {muted ? t('🔕 新顾客不响', '🔕 Sound off') : t('🔔 新顾客会响', '🔔 Sound on')}
                  </Button>
                </div>
                <Reminders room={room} />

                <div className="flex items-center justify-between gap-2">
                  <SectionTitle>{t(`我的顾客 ${room.heldCount}/${room.maxHeld}`, `My customers ${room.heldCount}/${room.maxHeld}`)}</SectionTitle>
                  {mine.some((m) => m.phone) && (
                    <Button size="sm" variant="tertiary" disabled={busy} onClick={() => void download(mine)}>
                      {t('⬇️ 下载全部', '⬇️ Download all')}
                    </Button>
                  )}
                </div>
                {mine.length === 0 ? (
                  <EmptyState icon="📞" title={t('手上还没有顾客', 'No customers yet')} hint={t('点下面「拿一个」', 'Tap “Take one” below')} />
                ) : (
                  mine.map((m) => (
                    <MineCard
                      key={m.id}
                      lead={m}
                      busy={busy}
                      onRelease={() => release(m.id)}
                      onReport={(b) => report(m, b)}
                      onCall={() => startCall(m.id)}
                      onDownload={() => void download([m])}
                    />
                  ))
                )}

                <SectionTitle>{t('池子', 'Pool')}</SectionTitle>
                <Card className="flex items-center justify-between gap-3">
                  <p className="text-ink-700 text-sm">
                    {room.poolCount === 0
                      ? t('池子里没有能给你的号码', 'Nothing in the pool for you')
                      : t(`还有 ${room.poolCount} 个号码`, `${room.poolCount} number(s) waiting`)}
                  </p>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || room.poolCount === 0 || room.heldCount >= room.maxHeld}
                    onClick={() => void claim()}
                  >
                    {t('拿一个', 'Take one')}
                  </Button>
                </Card>
              </>
            )}
          </>
        )}
      </Body>
      <Toast message={msg} tone="error" onClose={() => setMsg(null)} />
    </Screen>
  )
}

function Reminders({ room }: { room: RoomData }) {
  const t = useT()
  if (room.reminders.length === 0) return null
  return (
    <Card className="border-warning-600/40 bg-warning-50 space-y-1">
      {room.reminders.map((r) => {
        const lead = room.mine.find((m) => m.id === r.leadId)
        const who = lead?.name || lead?.project || ''
        const when =
          r.kind === 'appt' && typeof r.at === 'number'
            ? new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' })
            : String(r.at)
        return (
          <p key={`${r.leadId}-${r.kind}`} className="text-sm">
            {r.kind === 'appt'
              ? t(`⏰ 约见 ${who} · ${when}`, `⏰ Appointment ${who} · ${when}`)
              : t(`⏰ 今天要跟进 ${who}`, `⏰ Follow up ${who} today`)}
          </p>
        )
      })}
    </Card>
  )
}

function MineCard({
  lead,
  busy,
  onRelease,
  onReport,
  onCall,
  onDownload,
}: {
  lead: MineItem
  busy: boolean
  onRelease: () => void
  /** 点了号码去打电话（座位保留） */
  onCall: () => void
  /** 报结果（画面先改，错了会弹提示、再读回真的样子） */
  onReport: (body: Record<string, unknown>) => Promise<void>
  /** 下载这一条（有号码才有） */
  onDownload?: () => void
}) {
  const t = useT()
  const [pick, setPick] = useState<Result | null>(null)
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const locked = lead.status === 'locked'

  async function submit() {
    if (!pick) return
    const body: Record<string, unknown> = { result: pick }
    if (pick === 'appt') {
      const at = apptAtMs(date, time)
      if (at !== null) body.apptAt = at
    }
    if (pick === 'others' || note.trim()) body.note = note.trim()
    /* 选项先收起来：结果标签马上换，不用等服务端 */
    setPick(null)
    setNote('')
    setSending(true)
    try {
      await onReport(body)
    } finally {
      setSending(false)
    }
  }

  /* 在手上的：还能留多久 */
  let hint: string | null = null
  if (lead.status === 'held' && lead.until !== null) {
    const left = Math.max(0, Math.ceil((lead.until - Date.now()) / 60_000))
    hint =
      lead.result === null
        ? t(`${ageText(left)}内要报结果，不然回池`, `Record a result within ${ageText(left)} or it goes back`)
        : t(`还能留 ${ageText(left)}`, `Stays with you for ${ageText(left)}`)
  } else if (lead.status === 'locked') {
    /* 回池的不写「回池了」：自己照样跟进就好；只有被约走（锁住）要说 */
    hint = statusLabel(lead.status)
  }

  function choose(r: Result) {
    const next = pick === r ? null : r
    setPick(next)
    /* APPT：日期时间先填好（现在往后的整 15 分钟），要改再点开 */
    if (next === 'appt' && (!date || !time)) {
      const d = apptDefault(Date.now())
      if (!date) setDate(d.date)
      if (!time) setTime(d.time)
    }
  }

  return (
    <Card className={cx('space-y-3', locked && 'border-warning-600/40 bg-warning-50')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{lead.name || t('（没名字）', '(no name)')}</p>
          <p className="text-ink-500 truncate text-sm">{lead.project}</p>
          {typeof lead.takenAt === 'number' && (
            <p className="text-ink-500 text-xs">{t(`拿到：${takenText(lead.takenAt)}`, `Taken: ${takenText(lead.takenAt)}`)}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {lead.result && <Pill tone="brand">{resultLabel(lead.result)}</Pill>}
          {onDownload && lead.phone && (
            <Button size="sm" variant="tertiary" onClick={onDownload} aria-label={t('下载这个号码', 'Download this lead')}>
              ⬇️
            </Button>
          )}
        </div>
      </div>
      {hint && <p className={cx('text-sm', locked ? 'text-warning-600 font-medium' : 'text-ink-500')}>{hint}</p>}
      {lead.phone && (
        <a href={telHref(lead.phone)} onClick={onCall} className="text-brand-600 block py-1 text-lg font-semibold">
          {lead.phone}
        </a>
      )}
      {!locked && (
        <div className="flex flex-wrap gap-2">
          {RESULTS.map((r) => (
            <button
              key={r}
              onClick={() => choose(r)}
              className={cx(
                'h-11 rounded-lg px-3 text-label',
                pick === r ? 'bg-brand-solid text-on-brand font-semibold' : 'bg-fill text-ink-900 active:bg-fill-strong',
              )}
            >
              {resultLabel(r)}
            </button>
          ))}
        </div>
      )}

      {(pick === 'followup' || pick === 'others') && (
        <p className="text-ink-500 text-sm">
          {t(`跟进 3 天：${followDay(Date.now()).slice(5)} 提醒你`, `Follow up for 3 days: reminder on ${followDay(Date.now()).slice(5)}`)}
        </p>
      )}
      {pick === 'appt' && (
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <input type="date" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} aria-label={t('约见日期', 'Date')} />
          </div>
          <div className="min-w-0 flex-1">
            <input type="time" className={inputClass} value={time} onChange={(e) => setTime(e.target.value)} aria-label={t('约见时间', 'Time')} />
          </div>
        </div>
      )}
      {pick === 'others' && (
        <input className={inputClass} value={note} maxLength={500} placeholder={t('备注（必填）', 'Note (required)')} onChange={(e) => setNote(e.target.value)} />
      )}
      {pick && (
        <Button
          variant="primary"
          block
          disabled={
            sending ||
            (pick === 'appt' && apptAtMs(date, time) === null) ||
            (pick === 'others' && !note.trim())
          }
          onClick={submit}
        >
          {t(`确认 ${resultLabel(pick)}`, `Confirm ${resultLabel(pick)}`)}
        </Button>
      )}

      {lead.status === 'held' && (
        <Button size="sm" variant="tertiary" disabled={busy} onClick={onRelease}>
          {t('放回池子', 'Put back')}
        </Button>
      )}
    </Card>
  )
}
