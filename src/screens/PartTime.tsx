import { useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { Body, Button, Card, Screen, TopBar } from '@/components/ui'
import { ptLogin, ptTokenOf, SalesError, salesErrorText } from '@/lib/sales'
import { signOut } from '@/store/useAuth'

/* ------------------------------------------------------------------ *
 * Part time：组长发的临时 link（<app>/#/pt/<token>）
 *
 * main.tsx 一开始就把 token 从地址栏拿走（rememberPtToken），存在 sessionStorage：
 * 刷新不会再登一次，地址栏里也不留着那把能登录的钥匙。
 * App 看到有 token 就先画 PartTimeLogin：换成登录 → 进销售部。
 * part time 登录之后整个 App 只有他那间办公室的销售部（App 里 ptOfficeOf 那一段），
 * 不用进球群，也看不到别的。
 * ------------------------------------------------------------------ */

const KEY = 'rally.ptToken'

/** main.tsx 在画之前调：地址里有 part time link 就记下、抹掉 */
export function rememberPtToken(): void {
  try {
    const token = ptTokenOf(window.location.hash)
    if (!token) return
    sessionStorage.setItem(KEY, token)
    const url = new URL(window.location.href)
    url.hash = ''
    history.replaceState(history.state, '', url.toString())
  } catch {
    /* 存不了就算了：下面 pendingPtToken 读不到，照平常打开 */
  }
}

export function pendingPtToken(): string | null {
  try {
    return sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}

function clearPtToken(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    /* 清不掉：下次打开会再换一次登录，也只是多一趟 */
  }
}

/** 点 link 进来：换登录。成功 → onDone（App 接着按 part time 画销售部） */
export function PartTimeLogin({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT()
  const [err, setErr] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    void ptLogin(token)
      .then(() => {
        clearPtToken()
        onDone()
      })
      .catch((e) => {
        clearPtToken()
        setErr(salesErrorText(e instanceof SalesError ? e.code : 'network'))
      })
  }, [token, onDone])

  return (
    <Screen>
      <TopBar title={t('销售部', 'Sales room')} />
      <Body>
        <Card className="space-y-3">
          {err ? (
            <>
              <p className="font-medium">{err}</p>
              <Button block onClick={onDone}>
                {t('好', 'OK')}
              </Button>
            </>
          ) : (
            <p className="text-ink-500 text-sm">{t('登录中…', 'Signing in…')}</p>
          )}
        </Card>
      </Body>
    </Screen>
  )
}

/** part time 的 link 过期 / 被停：说清楚，给一个退出 */
export function PartTimeEnded({ code }: { code: string }) {
  const t = useT()
  return (
    <Screen>
      <TopBar title={t('销售部', 'Sales room')} />
      <Body>
        <Card className="space-y-3">
          <p className="font-medium">{salesErrorText(code)}</p>
          <Button block onClick={() => void signOut()}>
            {t('退出', 'Sign out')}
          </Button>
        </Card>
      </Body>
    </Screen>
  )
}
