import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { Body, Button, Card, EmptyState, Pill, Screen, SectionTitle, Toast, TopBar, cx, inputClass } from '@/components/ui'
import { SalesStage } from '@/components/SalesStage'
import {
  ageText,
  apptAtMs,
  followOnChoices,
  newPoolIds,
  resultLabel,
  SalesError,
  salesCall,
  salesErrorText,
  telHref,
  type MineItem,
  type OfficeItem,
  type Result,
  type RoomData,
} from '@/lib/sales'
import { useVisiblePoll } from '@/lib/useVisiblePoll'
import { beep, isMuted, setMuted, unlockAudio } from '@/lib/salesBeep'

/* ------------------------------------------------------------------ *
 * 销售室
 *
 * 上面是舞台（3D 办公室，见 SalesStage；画不了就是 6 个座位格子），
 * 坐下之后下面才有池子和「我的顾客」。池子里只有项目和多久 ——
 * 号码只在「我的顾客」里出现（服务端也只在坐着的时候给）。
 * 站起来之后手上还有的顾客照样列出来（没有号码），可以报结果、放回池子。
 * 池子里来了新顾客「叮」一声（碰过页面之后才响；可以静音，记在这台机器上）。
 * ------------------------------------------------------------------ */

const POLL_MS = 10_000
const RESULTS: Result[] = ['npu', 'followup', 'appt', 'not_interested', 'others']

export function SalesRoom({ officeId }: { officeId: string }) {
  const t = useT()
  const back = useNav((s) => s.back)
  const replace = useNav((s) => s.replace)
  const [room, setRoom] = useState<RoomData | null>(null)
  const [others, setOthers] = useState<OfficeItem[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [muted, setMutedState] = useState(isMuted)
  /* 上一轮池子里有哪些（null = 还没坐着读过，第一轮不响） */
  const poolSeen = useRef<Set<string> | null>(null)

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
      setMsg(salesErrorText(code))
      if (code === 'not-member') replace({ name: 'offices' })
    },
    [replace],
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
      if (newPoolIds(poolSeen.current, r.pool).length > 0) beep()
      poolSeen.current = new Set(r.pool.map((p) => p.id))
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
  const claim = (leadId: string) =>
    act('claim', { leadId }, (r) => ({ ...r, pool: r.pool.filter((p) => p.id !== leadId) }))
  const release = (leadId: string) =>
    act('release', { leadId }, (r) => ({ ...r, mine: r.mine.filter((m) => m.id !== leadId) }))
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

  return (
    <Screen>
      <TopBar title={t('销售部', 'Sales room')} onBack={back} />
      <Body className="space-y-4">
        {!room ? (
          <p className="text-ink-500 text-sm">{t('读取中…', 'Loading…')}</p>
        ) : (
          <>
            <SalesStage
              seats={room.seats}
              scene={room.scene}
              legacyFull={room.legacyFull === true}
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
                <SectionTitle>{t(`还在我手上 ${mine.length}`, `Still mine ${mine.length}`)}</SectionTitle>
                <p className="text-ink-500 text-sm">
                  {t('坐下才看得到号码；没坐着也可以报结果、放回池子', 'Sit down to see the numbers. You can still record a result or put one back.')}
                </p>
                {mine.map((m) => (
                  <MineCard key={m.id} lead={m} busy={busy} onRelease={() => release(m.id)} onReport={(b) => report(m, b)} onCall={() => startCall(m.id)} />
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

                <SectionTitle>{t(`我的顾客 ${mine.length}/5`, `My customers ${mine.length}/5`)}</SectionTitle>
                {mine.length === 0 ? (
                  <EmptyState icon="📞" title={t('手上还没有顾客', 'No customers yet')} hint={t('从下面的池子拿', 'Take one from the pool below')} />
                ) : (
                  mine.map((m) => (
                    <MineCard key={m.id} lead={m} busy={busy} onRelease={() => release(m.id)} onReport={(b) => report(m, b)} onCall={() => startCall(m.id)} />
                  ))
                )}

                <SectionTitle>{t(`池子 ${room.pool.length}`, `Pool ${room.pool.length}`)}</SectionTitle>
                {room.pool.length === 0 ? (
                  <EmptyState icon="🫙" title={t('池子是空的', 'The pool is empty')} />
                ) : (
                  <div className="space-y-2">
                    {room.pool.map((p) => (
                      <Card key={p.id}>
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate font-medium">{p.project || t('（没写项目）', '(no project)')}</p>
                            <p className="text-ink-500 text-sm">{ageText(p.ageMin)}</p>
                          </div>
                          <Button size="sm" variant="primary" disabled={busy} onClick={() => claim(p.id)}>
                            {t('拿', 'Take')}
                          </Button>
                        </div>
                      </Card>
                    ))}
                  </div>
                )}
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
}: {
  lead: MineItem
  busy: boolean
  onRelease: () => void
  /** 点了号码去打电话（座位保留） */
  onCall: () => void
  /** 报结果（画面先改，错了会弹提示、再读回真的样子） */
  onReport: (body: Record<string, unknown>) => Promise<void>
}) {
  const t = useT()
  const [pick, setPick] = useState<Result | null>(null)
  const [followOn, setFollowOn] = useState('')
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const choices = followOnChoices(Date.now())

  async function submit() {
    if (!pick) return
    const body: Record<string, unknown> = { result: pick }
    if (pick === 'followup') body.followOn = followOn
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

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{lead.name || t('（没名字）', '(no name)')}</p>
          <p className="text-ink-500 truncate text-sm">{lead.project}</p>
        </div>
        {lead.result && <Pill tone="brand">{resultLabel(lead.result)}</Pill>}
      </div>
      {lead.phone && (
        <a href={telHref(lead.phone)} onClick={onCall} className="text-brand-600 block py-1 text-lg font-semibold">
          {lead.phone}
        </a>
      )}
      <div className="flex flex-wrap gap-2">
        {RESULTS.map((r) => (
          <button
            key={r}
            onClick={() => setPick(pick === r ? null : r)}
            className={cx(
              'h-11 rounded-lg px-3 text-label',
              pick === r ? 'bg-brand-solid text-on-brand font-semibold' : 'bg-fill text-ink-900 active:bg-fill-strong',
            )}
          >
            {resultLabel(r)}
          </button>
        ))}
      </div>

      {pick === 'followup' && (
        <div className="flex flex-wrap gap-2">
          {choices.map((d, i) => (
            <button
              key={d}
              onClick={() => setFollowOn(d)}
              className={cx('h-11 rounded-lg px-3 text-label', followOn === d ? 'bg-brand-100 text-brand-600 font-semibold' : 'bg-fill')}
            >
              {i === 0 ? t('今天', 'Today') : d.slice(5)}
            </button>
          ))}
        </div>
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
            (pick === 'followup' && !followOn) ||
            (pick === 'appt' && apptAtMs(date, time) === null) ||
            (pick === 'others' && !note.trim())
          }
          onClick={submit}
        >
          {t(`确认 ${resultLabel(pick)}`, `Confirm ${resultLabel(pick)}`)}
        </Button>
      )}

      <Button size="sm" variant="tertiary" disabled={busy} onClick={onRelease}>
        {t('放回池子', 'Put back')}
      </Button>
    </Card>
  )
}
