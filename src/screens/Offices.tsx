import { useCallback, useEffect, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useNav } from '@/store/useNav'
import { useAuth } from '@/store/useAuth'
import { Body, Button, Card, EmptyState, Field, Screen, SectionTitle, Toast, TopBar, inputClass } from '@/components/ui'
import { registerOffice, SalesError, salesCall, salesErrorText, type OfficeItem } from '@/lib/sales'

/* ------------------------------------------------------------------ *
 * 办公室列表
 *
 * 我当组长的排第一（点进去是组长屏），我加入的点进去是销售室。
 * 下面是用组长给的 code 加入一间，和「连接我的办公室电脑」。
 * ------------------------------------------------------------------ */

export function Offices() {
  const t = useT()
  const back = useNav((s) => s.back)
  const push = useNav((s) => s.push)
  const { session } = useAuth()
  const signedIn = !!session

  const [list, setList] = useState<OfficeItem[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  /* 钥匙只活在这个组件里：只显示一次，离开这一屏就没了 */
  const [key, setKey] = useState<string | null>(null)
  const [hasOffice, setHasOffice] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await salesCall<{ offices: OfficeItem[] }>('offices', {})
      setList(r.offices)
    } catch (e) {
      setList([])
      setMsg(salesErrorText(e instanceof SalesError ? e.code : 'network'))
    }
  }, [])

  useEffect(() => {
    if (signedIn) void load()
  }, [signedIn, load])

  async function join() {
    setBusy(true)
    try {
      const r = await salesCall<{ officeId: string }>('join', { code: code.trim(), displayName: name.trim() })
      setCode('')
      push({ name: 'salesRoom', officeId: r.officeId })
    } catch (e) {
      setMsg(salesErrorText(e instanceof SalesError ? e.code : 'network'))
    } finally {
      setBusy(false)
    }
  }

  async function connect() {
    setBusy(true)
    setHasOffice(false)
    const r = await registerOffice()
    setBusy(false)
    if (r.ok) {
      setKey(r.key)
      void load()
    } else if (r.reason === 'has-office') {
      setHasOffice(true)
    } else {
      setMsg(salesErrorText('network'))
    }
  }

  async function copyKey() {
    if (!key) return
    try {
      await navigator.clipboard.writeText(key)
      setMsg(t('已复制', 'Copied'))
    } catch {
      setMsg(t('复制不了，长按框里的字手动复制', 'Cannot copy — select the text and copy by hand'))
    }
  }

  return (
    <Screen>
      <TopBar title={t('办公室', 'Offices')} onBack={back} />
      <Body className="space-y-4">
        {!signedIn ? (
          <EmptyState icon="🏢" title={t('请先登录', 'Sign in first')} hint={t('到「我的」登录之后再来', 'Sign in from Me, then come back')} />
        ) : (
          <>
            <SectionTitle>{t('我的办公室', 'My offices')}</SectionTitle>
            {list === null ? (
              <p className="text-ink-500 text-sm">{t('读取中…', 'Loading…')}</p>
            ) : list.length === 0 ? (
              <EmptyState icon="🏢" title={t('还没有办公室', 'No office yet')} hint={t('用组长给的 code 加入一间', 'Join one with the leader’s code')} />
            ) : (
              <div className="space-y-2">
                {list.map((o) => (
                  <Card
                    key={o.id}
                    onClick={() =>
                      push(o.role === 'leader' ? { name: 'salesLeader', officeId: o.id } : { name: 'salesRoom', officeId: o.id })
                    }
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{o.name || t('办公室', 'Office')}</span>
                      <span className="text-ink-500 shrink-0 text-sm">
                        {o.role === 'leader' ? t('组长 · 管理', 'Leader · manage') : t('进去', 'Enter')}
                      </span>
                    </div>
                  </Card>
                ))}
              </div>
            )}

            <SectionTitle>{t('加入办公室', 'Join an office')}</SectionTitle>
            <Card className="space-y-3">
              <Field label={t('组长给的 code', 'Leader’s code')}>
                <input
                  className={inputClass}
                  value={code}
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={32}
                  onChange={(e) => setCode(e.target.value)}
                />
              </Field>
              <Field label={t('你的显示名', 'Your display name')}>
                <input className={inputClass} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Button variant="primary" block disabled={busy || !code.trim() || !name.trim()} onClick={join}>
                {t('加入', 'Join')}
              </Button>
            </Card>

            <SectionTitle>{t('我是组长', 'I am the leader')}</SectionTitle>
            <Card className="space-y-3">
              <Button block disabled={busy || key !== null} onClick={connect}>
                {t('连接我的办公室电脑', 'Connect my office computer')}
              </Button>
              {hasOffice && (
                <p className="text-sm">{t('你的账号已经连接过一间办公室', 'Your account is already connected to an office')}</p>
              )}
              {key && (
                <div className="space-y-2">
                  <p className="text-danger-600 text-sm font-medium">
                    {t('只显示这一次，贴到办公室电脑的设定页「销售部」', 'Shown only once — paste it into the office computer’s settings page “销售部”')}
                  </p>
                  <textarea
                    readOnly
                    rows={2}
                    value={key}
                    onFocus={(e) => e.currentTarget.select()}
                    className="border-line bg-fill w-full rounded-xl border p-3 font-mono text-sm break-all"
                  />
                  <Button size="sm" onClick={copyKey}>
                    {t('复制', 'Copy')}
                  </Button>
                </div>
              )}
            </Card>
          </>
        )}
      </Body>
      <Toast message={msg} onClose={() => setMsg(null)} />
    </Screen>
  )
}
