import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { useAuth } from '@/store/useAuth'
import { Body, Button, Card, EmptyState, Field, Pill, Screen, Segmented, SectionTitle, Toast, TopBar, inputClass } from '@/components/ui'
import {
  ageText,
  assignOptions,
  resultLabel,
  SalesError,
  salesCall,
  salesErrorText,
  telHref,
  type LeaderData,
  type LeaderLead,
} from '@/lib/sales'
import { useVisiblePoll } from '@/lib/useVisiblePoll'

/* ------------------------------------------------------------------ *
 * 组长的管理屏
 *
 * 所有线索（带号码）、谁坐着、谁拿了什么、谁看过哪个号码。
 * 10 秒刷新一次，页面藏起来就停。组长自己不坐、不拿 ——
 * 想让谁跟，用「分配」。
 * ------------------------------------------------------------------ */

type Filter = 'pool' | 'held' | 'bin'

export function SalesLeader({ officeId }: { officeId: string }) {
  const t = useT()
  const back = useNav((s) => s.back)
  const replace = useNav((s) => s.replace)
  const { session } = useAuth()
  const [data, setData] = useState<LeaderData | null>(null)
  const [filter, setFilter] = useState<Filter>('pool')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /* 新 code 只显示这一次 —— 库里只有哈希，关掉就找不回来了 */
  const [code, setCode] = useState<string | null>(null)
  const [removedHint, setRemovedHint] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const fail = useCallback(
    (e: unknown) => {
      const c = e instanceof SalesError ? e.code : 'network'
      setMsg(salesErrorText(c))
      if (c === 'not-leader') replace({ name: 'offices' })
    },
    [replace],
  )

  const load = useCallback(async () => {
    try {
      const r = await salesCall<LeaderData>('leader', { officeId })
      if (alive.current) setData(r)
    } catch (e) {
      if (alive.current) fail(e)
    }
  }, [officeId, fail])

  useVisiblePoll(() => void load(), 10_000)

  async function act(action: string, body: object, after?: (r: unknown) => void): Promise<boolean> {
    let ok = false
    setBusy(true)
    try {
      const r = await salesCall<unknown>(action, body)
      ok = true
      after?.(r)
    } catch (e) {
      fail(e)
    } finally {
      if (alive.current) setBusy(false)
    }
    await load()
    return ok
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setMsg(t('已复制', 'Copied'))
    } catch {
      setMsg(t('复制不了，手动复制', 'Cannot copy — copy by hand'))
    }
  }

  const leads = (data?.leads ?? []).filter((l) => l.state === filter)
  const agents = (data?.members ?? []).filter((m) => !m.removed)
  const options = assignOptions(data?.members ?? [], session?.user.id ?? null, t('我自己', 'Myself'))
  const leadName = (id: string) => {
    const l = data?.leads.find((x) => x.id === id)
    return l ? l.name || l.project || l.phone : ''
  }
  const seated = (data?.seats ?? []).filter((s) => s.name !== null)

  return (
    <Screen>
      <TopBar title={t('销售部 · 组长', 'Sales · leader')} onBack={back} />
      <Body className="space-y-4">
        {!data ? (
          <p className="text-ink-500 text-sm">{t('读取中…', 'Loading…')}</p>
        ) : (
          <>
            <SectionTitle>{t('现在坐着的', 'Seated now')}</SectionTitle>
            <Card>
              {seated.length === 0 ? (
                <p className="text-ink-500 text-sm">{t('没有人', 'Nobody')}</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {seated.map((s) => (
                    <Pill key={s.seat} tone="success">
                      {s.seat} · {s.name || t('有人', 'Someone')}
                    </Pill>
                  ))}
                </div>
              )}
            </Card>

            <SectionTitle>{t('顾客', 'Leads')}</SectionTitle>
            <Segmented<Filter>
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'pool', label: t('池子', 'Pool') },
                { value: 'held', label: t('在手上', 'Held') },
                { value: 'bin', label: t('垃圾桶', 'Bin') },
              ]}
            />
            {leads.length === 0 ? (
              <EmptyState icon="📭" title={t('这里没有', 'None here')} />
            ) : (
              <div className="space-y-2">
                {leads.map((l) => (
                  <LeadRow
                    key={l.id}
                    lead={l}
                    agents={options}
                    busy={busy}
                    onAssign={(uid) => act('assign', { leadId: l.id, uid })}
                    onRestore={() => act('restore', { leadId: l.id })}
                    onRelease={() => act('release', { leadId: l.id })}
                  />
                ))}
              </div>
            )}

            <AddForm
              busy={busy}
              onAdd={(f) => act('add', f, () => setMsg(t('已加入池子', 'Added to the pool')))}
            />

            <SectionTitle>{t('成员', 'Members')}</SectionTitle>
            <Card className="space-y-2">
              {agents.length === 0 && <p className="text-ink-500 text-sm">{t('还没有人加入', 'Nobody has joined')}</p>}
              {agents.map((m) => (
                <div key={m.uid} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">{m.name}</span>
                  <Button
                    size="sm"
                    variant="dangerSoft"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm(t(`移出 ${m.name}？他手上的顾客会放回池子。`, `Remove ${m.name}? Their leads go back to the pool.`))) return
                      void act('remove', { uid: m.uid }, () => setRemovedHint(true))
                    }}
                  >
                    {t('移出', 'Remove')}
                  </Button>
                </div>
              ))}
            </Card>

            <SectionTitle>{t('加入 code', 'Join code')}</SectionTitle>
            <Card className="space-y-3">
              {removedHint && (
                <p className="text-warning-600 text-sm">{t('要换 code，不然他可以用旧 code 再进来', 'Change the code, or he can come back with the old one')}</p>
              )}
              <Button
                block
                disabled={busy}
                onClick={() => act('code', {}, (r) => setCode((r as { code?: string }).code ?? null))}
              >
                {t('换 code', 'New code')}
              </Button>
              {code && (
                <div className="space-y-2">
                  <p className="text-ink-500 text-sm">{t('只显示这一次，发给要加入的人', 'Shown once — send it to the people joining')}</p>
                  <div className="flex items-center gap-2">
                    <span className="bg-fill flex-1 rounded-xl px-3 py-3 text-center font-mono text-xl tracking-widest">{code}</span>
                    <Button size="sm" onClick={() => copy(code)}>
                      {t('复制', 'Copy')}
                    </Button>
                  </div>
                </div>
              )}
            </Card>

            <SectionTitle>{t('谁看过号码', 'Phone views')}</SectionTitle>
            <Card className="space-y-1">
              {data.views.length === 0 && <p className="text-ink-500 text-sm">{t('还没有记录', 'No views yet')}</p>}
              {data.views.slice(0, 50).map((v, i) => (
                <p key={i} className="text-sm">
                  <span className="font-medium">{v.name || '?'}</span>
                  <span className="text-ink-500"> · {leadName(v.leadId)} · {v.at ? ageAgo(v.at) : ''}</span>
                </p>
              ))}
            </Card>
          </>
        )}
      </Body>
      <Toast message={msg} tone="error" onClose={() => setMsg(null)} />
    </Screen>
  )
}

const ageAgo = (at: number) => `${ageText((Date.now() - at) / 60_000)}前`

function stateLine(l: LeaderLead, t: ReturnType<typeof useT>): string {
  if (l.state === 'pool') return t(`在池子 · ${l.receivedAt ? ageAgo(l.receivedAt) : ''}`, `In pool · ${l.receivedAt ? ageAgo(l.receivedAt) : ''}`)
  if (l.state === 'bin') return t('垃圾桶', 'Bin')
  const who = l.holderName || t('有人', 'Someone')
  return `${who}${l.assigned ? t('（分配）', ' (assigned)') : ''} · ${l.result ? resultLabel(l.result) : t('还没报结果', 'no result yet')}`
}

function LeadRow({
  lead,
  agents,
  busy,
  onAssign,
  onRestore,
  onRelease,
}: {
  lead: LeaderLead
  agents: { uid: string; name: string }[]
  busy: boolean
  onAssign: (uid: string) => void
  onRestore: () => void
  onRelease: () => void
}) {
  const t = useT()
  const [uid, setUid] = useState('')
  return (
    <Card className="space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">{lead.name || t('（没名字）', '(no name)')}</p>
          <p className="text-ink-500 truncate text-sm">{lead.project}</p>
        </div>
        <a href={telHref(lead.phone)} className="text-brand-600 shrink-0 font-semibold">
          {lead.phone}
        </a>
      </div>
      <p className="text-ink-500 text-sm">{stateLine(lead, t)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {lead.state !== 'bin' && agents.length > 0 && (
          <>
            <select className="border-line bg-fill h-11 min-w-0 flex-1 rounded-lg border px-2 text-sm" value={uid} onChange={(e) => setUid(e.target.value)} aria-label={t('分配给', 'Assign to')}>
              <option value="">{t('分配给…', 'Assign to…')}</option>
              {agents.map((m) => (
                <option key={m.uid} value={m.uid}>
                  {m.name}
                </option>
              ))}
            </select>
            <Button size="sm" disabled={busy || !uid} onClick={() => onAssign(uid)}>
              {t('分配', 'Assign')}
            </Button>
          </>
        )}
        {lead.state === 'bin' && (
          <Button size="sm" disabled={busy} onClick={onRestore}>
            {t('恢复', 'Restore')}
          </Button>
        )}
        {lead.state === 'held' && (
          <Button size="sm" variant="tertiary" disabled={busy} onClick={onRelease}>
            {t('放回池子', 'Put back')}
          </Button>
        )}
      </div>
    </Card>
  )
}

function AddForm({ busy, onAdd }: { busy: boolean; onAdd: (f: { name: string; phone: string; project: string }) => Promise<boolean> }) {
  const t = useT()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [project, setProject] = useState('')
  return (
    <>
      <SectionTitle>{t('手动加一个', 'Add a lead')}</SectionTitle>
      <Card className="space-y-3">
        <Field label={t('名字', 'Name')}>
          <input className={inputClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('号码', 'Phone')}>
          <input className={inputClass} type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label={t('项目', 'Project')}>
          <input className={inputClass} value={project} maxLength={100} onChange={(e) => setProject(e.target.value)} />
        </Field>
        <Button
          variant="primary"
          block
          disabled={busy || !phone.trim()}
          onClick={async () => {
            const ok = await onAdd({ name: name.trim(), phone: phone.trim(), project: project.trim() })
            if (!ok) return
            setName('')
            setPhone('')
            setProject('')
          }}
        >
          {t('加入池子', 'Add to pool')}
        </Button>
      </Card>
    </>
  )
}
