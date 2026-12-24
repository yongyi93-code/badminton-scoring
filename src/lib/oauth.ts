import { pick } from './i18n'
import { supabase } from './supabase'

/* ------------------------------------------------------------------ *
 * 用 Google / Apple 登录
 *
 * 按一下就进来，不用注册、不用记密码。Supabase 原生支持这两家：
 * 跳到 Google / Apple 的页面点同意，跳回来就登录好了（PKCE，回来时
 * 地址上带 ?code=，supabase.ts 里 looksLikeAuthCallback 认得它）。
 *
 * -------------------------------------------------------------------
 * 按钮只在后台开了才出现
 *
 * 开一个登录方式要在 Supabase 后台填 Google / Apple 给的钥匙。没开的
 * 时候按下去只会跳到一个报错页。所以先问一次 Supabase「你开了哪些」
 * （/auth/v1/settings，公开接口，用前端那把公开 key 就能问），
 * 开了哪个才显示哪个按钮 —— 代码可以先上线，后台什么时候配好，
 * 按钮什么时候自己出现。
 *
 * -------------------------------------------------------------------
 * 同一个邮箱会接到同一个账号上
 *
 * 用 Gmail 注册过的人，再用同一个 Gmail 按「用 Google 继续」，
 * Supabase 会把两种登录方式挂在同一个账号上（邮箱都验证过的前提下），
 * 战绩不会分成两份。
 * ------------------------------------------------------------------ */

export type Provider = 'google' | 'apple'

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined
const KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

/** 从 /auth/v1/settings 的回答里挑出开着的那几个。纯函数，好测 */
export function enabledProviders(settings: unknown): Provider[] {
  const ext = (settings as { external?: Record<string, unknown> } | null)?.external ?? {}
  return (['google', 'apple'] as Provider[]).filter((p) => ext[p] === true)
}

let cached: Promise<Provider[]> | null = null

/** 后台开了哪些。问一次就记住；问不到就当一个都没开（不显示按钮，不报错） */
export function availableProviders(): Promise<Provider[]> {
  if (!URL_ || !KEY) return Promise.resolve([])
  cached ??= fetch(`${URL_}/auth/v1/settings`, { headers: { apikey: KEY } })
    .then((r) => (r.ok ? r.json() : null))
    .then(enabledProviders)
    .catch(() => {
      cached = null
      return []
    })
  return cached
}

/**
 * 是不是在 WhatsApp / Facebook / Instagram / 微信 这类 App 自带的浏览器里。
 *
 * Google 明确禁止在这种「内嵌浏览器」里登录（会显示 403 disallowed_useragent），
 * 而球友多半是从 WhatsApp 群里点链接进来的。与其让他撞那个英文报错页，
 * 不如先说清楚：用手机自己的浏览器打开。
 */
export function inAppBrowser(ua: string): boolean {
  return /FBAN|FBAV|Instagram|WhatsApp|MicroMessenger|Line\/|; wv\)|TikTok|musical_ly/i.test(ua)
}

export async function signInWith(provider: Provider): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!supabase) return { ok: false, error: pick('还没接云端', 'Cloud is not set up') }
  /*
   * 回到现在这个地址（不带 ?_v= 之类的参数），PWA 装在主屏上的也回得来。
   * 这个地址要在 Supabase 后台 Authentication → URL Configuration 的
   * Redirect URLs 里，否则会被退回到 Site URL。
   */
  const back = `${window.location.origin}${window.location.pathname}`
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: back },
  })
  if (error) return { ok: false, error: error.message }
  /* 成功的话浏览器已经在跳转了，这里不会再有下文 */
  return { ok: true }
}
