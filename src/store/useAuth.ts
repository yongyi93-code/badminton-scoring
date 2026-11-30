import { useSyncExternalStore } from 'react'
import { OTP_CHANNEL } from '@/lib/phone'
import type { Session } from '@supabase/supabase-js'
import { pick } from '@/lib/i18n'
import { arrivedFromRecovery, supabase } from '@/lib/supabase'
import { flushNow, startSync, stopSync } from '@/lib/sync'
import { startSocial, stopSocial } from '@/store/useSocial'
import { startTournamentSync, stopTournamentSync } from '@/lib/tournamentSync'
import { clearSignCache } from '@/lib/moments'
import { useApp } from '@/store/useApp'
import { startWallet, stopWallet } from '@/store/useWallet'
import { fetchWalletOpen } from '@/lib/wallet'
/* 那几句话和那两条岔路在 lib 里 —— 理由见那个文件开头 */
import { readableError, signUpOutcome, type AuthResult } from '@/lib/authText'
export { readableError, signUpOutcome, type AuthResult }
import { useSeen } from '@/store/useSeen'

/* ------------------------------------------------------------------ *
 * 登录状态
 *
 * 只管「是谁登录了」，不管数据同步 —— 那是下一步的事。
 *
 * 没接云端（supabase 是 null）时，这里一切照旧返回未登录，
 * 整个 App 照常跑。离线可用是底线，不能因为云端没接上就起不来。
 *
 * 用邮箱 + 密码，而不是邮件魔术链接：Supabase 免费版自带的邮件服务
 * 有频率限制，而这个 App 的注册高峰恰恰是「一队人同一晚上一起注册」——
 * 正好撞在限流上。密码注册一封邮件都不发（前提是后台把
 * Confirm email 关掉），八个人一起注册也不会卡。
 * ------------------------------------------------------------------ */

export type AuthState = {
  /** null = 未登录；undefined = 还在问 Supabase，别急着画界面 */
  session: Session | null | undefined
  /**
   * 正在走「忘记密码」的流程。
   *
   * 点邮件链接回来时，supabase 会用那个令牌建一个临时会话 —— 也就是
   * 说这个人此刻「已登录」，但他还没有可用的密码。界面必须认出这个
   * 状态并让他设一个新的，否则他这次关掉 App 就又进不来了。
   */
  recovering: boolean
}

let current: AuthState = {
  session: supabase ? undefined : null,
  /*
   * 从**重设密码**那种邮件链接进来的，先当成在重设密码。
   *
   * 不等 PASSWORD_RECOVERY 事件才置位：那个事件在 supabase 解析完
   * URL 之后才发，而解析是异步的 —— 中间那几十毫秒界面已经画完了，
   * 画的是「已登录」的样子，重设密码那一屏根本没出现过。
   *
   * -------------------------------------------------------------------
   * 这里原来认的是 arrivedFromAuthLink，那是**任何**邮件回调（线上撞过）
   *
   * 以前只有忘记密码一种邮件，两者恰好等价。接了真的发信服务、开了
   * 邮箱验证之后就多了一种 —— 于是新用户点完验证链接跳回来，看到的是
   * 「设一个新密码」。他刚注册完，没有旧密码可重设，只会以为自己
   * 弄错了什么。
   *
   * 现在只认 type=recovery。PKCE 那条路（?code=）两种长得一样，
   * 分辨不了，交给下面那个 PASSWORD_RECOVERY 事件兜底。
   */
  recovering: supabase !== null && arrivedFromRecovery,
}
const listeners = new Set<() => void>()

const emit = () => listeners.forEach((fn) => fn())

const set = (next: AuthState) => {
  current = next
  emit()
}

/*
 * 登录状态一变，同步跟着开或关。
 *
 * 放在这里而不是某个组件的 effect 里：同步是整个 App 的事，
 * 不该跟着某一屏挂载卸载。组件里写还会漏掉「App 一启动就已经登录着」
 * 这种情况。
 */
function follow(session: Session | null) {
  set({ ...current, session })
  if (session) {
    void startSync()
    /*
     * 好友和私聊跟着登录一起开。
     *
     * 它和 startSync 是两套完全分开的东西：那一套同步的是 records
     * （球局、比赛、球员，同一个球群的人都读得到），这一套走的是
     * friendships / messages（只有相关的人读得到）。挂在同一个地方
     * 只是因为「什么时候该开」是同一件事 —— 有人登录了。
     */
    startSocial()
    /* 淘汰赛表：和上面两套都分开（它跨球群，见 supabase/032） */
    startTournamentSync(session.user.id)
    /* 金币账本：读余额、补结离线时打完的场次（见 lib/wallet.ts） */
    void startWallet(session.user.id)
  } else {
    stopSync()
    stopSocial()
    stopTournamentSync()
    stopWallet()
    /*
     * 没登录也问一句钱包开没开张（wallet_is_open 谁都能问）：开张之前，
     * 绑了账号的球员照旧本地买；问不到之前按「不知道」不买（见 buyRoute）
     */
    void fetchWalletOpen()
  }
}

/* 启动时先问一次现有会话，之后交给 onAuthStateChange */
if (supabase) {
  supabase.auth
    .getSession()
    .then(({ data }) => follow(data.session))
    .catch(() => set({ ...current, session: null }))

  supabase.auth.onAuthStateChange((event, session) => {
    // supabase 认出这是重设密码的回调时会发这个事件，跟着置位
    if (event === 'PASSWORD_RECOVERY') set({ ...current, recovering: true })
    follow(session)
  })
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

/** 组件里用这个，登录状态一变就重渲染 */
export function useAuth() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => ({ session: null, recovering: false }) as AuthState,
  )
}

/** 当前登录的邮箱，没登录返回 null */
export const currentEmail = (): string | null =>
  current.session?.user.email ?? null


/**
 * 邮件里那个链接跳回哪儿。注册验证和重设密码共用一句。
 *
 * origin + pathname 正好是 GitHub Pages 那个子路径的样子。
 * 两处各写各的话，迟早有一处忘了改 —— 而忘了的那一处表现成
 * 「点了链接跳到一个不存在的地址」，发件人自己永远撞不到
 * （他那台电脑上 localhost 是通的）。
 */
const authRedirect = () => `${window.location.origin}${window.location.pathname}`

/** 云端没接上时统一给这句，省得每个入口各写一遍 */
const noCloud = () =>
  pick('还没接云端', 'Cloud sync is not set up')

export async function signIn(email: string, password: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  })
  if (!error) return { ok: true }
  return {
    ok: false,
    error: readableError(error.message),
    /*
     * 认的是原始那句英文，不是翻译过的 —— 翻译改一个字这里就失效，
     * 而失效的样子是「重发」按钮悄悄不出现了，没人会发现。
     */
    unconfirmed: /email not confirmed/i.test(error.message),
  }
}

export async function signUp(email: string, password: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    /*
     * 验证邮件里那个链接跳回哪儿。
     *
     * 不给的话用的是后台那个 Site URL —— 而它默认是 localhost，
     * 于是别人点开验证链接死在一个只有我这台电脑才有的地址上。
     * 和 sendPasswordReset 同一条道理，那边一直有这一句，
     * 这边漏了；漏着没出事只是因为**以前根本没真发过验证邮件**。
     *
     * 后台 URL Configuration 的 Redirect URLs 里也得有这个地址，
     * 否则 Supabase 会拒绝跳转 —— 那一条只能在后台配。
     */
    options: { emailRedirectTo: authRedirect() },
  })
  if (error) return { ok: false, error: readableError(error.message) }
  /*
   * identities 是空数组 = 这个邮箱已经注册过了。
   *
   * Supabase 在这种情况下既不报错也不发信，只回一个空壳用户 —— 它
   * 不想让人拿注册接口去扫「谁有账号」。代价是**老实的用户也被瞒着**：
   * 不认这一条的话，App 会告诉他「验证邮件发出去了」，而那封信不存在。
   *
   * 用 Array.isArray 兜一道：万一哪天这个字段没回来（undefined），
   * 宁可走回「去邮箱点链接」那条，也不要凭空说「这个邮箱有人用了」——
   * 后者会把一个真正的新用户挡在门外。
   */
  const identities = data.user?.identities
  return signUpOutcome({
    hasSession: Boolean(data.session),
    alreadyRegistered: Array.isArray(identities) && identities.length === 0,
    email: email.trim(),
  })
}


/* ------------------------------------------------------------------ *
 * 手机号那条路
 *
 * 和邮箱那条的区别不只是「填的东西不一样」：
 *
 *   邮箱   注册和登录是两件事（注册要设密码，登录要记得密码）
 *   手机号 **只有一件事** —— 要一条验证码，填进去就进来了。
 *          第一次来就是注册，以后来就是登录，人根本不用知道区别。
 *
 * 这正是做这条路的理由：这是给「连邮箱都嫌麻烦」的人用的，
 * 而「注册还是登录」「密码是什么」是两道凭空多出来的坎。
 * 没有密码，也就没有「忘了密码」。
 * ------------------------------------------------------------------ */


/**
 * 发一条验证码过去。
 *
 * 走哪条道（短信还是 WhatsApp）由 lib/phone 的 OTP_CHANNEL 说了算 ——
 * 和界面上那几句话共用同一个开关，不然改了开关界面就开始说假话。
 *
 * **号码必须是已经归一化过的**（lib/phone 的 normalizePhone）。
 * 不归一化的话，同一个人用三种写法会注册出三个账号 —— 而他看到的
 * 只是「登进去什么都没了」。所以这里再挡一道：形状不对就不发，
 * 省一条钱，也省一个错号。
 */
export async function sendPhoneCode(e164: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  if (!/^\+\d{8,15}$/.test(e164)) {
    return { ok: false, error: pick('这个号码不对，检查一下', 'That number does not look right') }
  }
  const { error } = await supabase.auth.signInWithOtp({
    phone: e164,
    options: { channel: OTP_CHANNEL },
  })
  return error ? { ok: false, error: readableError(error.message) } : { ok: true }
}

/**
 * 填验证码，进来。
 *
 * type 是 `'sms'` 而不是 `'whatsapp'` —— 这一点容易写错：
 * channel 管的是「从哪条道发出去」，而 verifyOtp 的 type 管的是
 * 「这是手机那一类的码」。装在这个仓库里的那份类型定义写着
 * `MobileOtpType = 'sms' | 'phone_change' | …`，根本没有 whatsapp 这一档。
 */
export async function verifyPhoneCode(e164: string, code: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.auth.verifyOtp({
    phone: e164,
    token: code,
    type: 'sms',
  })
  return error ? { ok: false, error: readableError(error.message) } : { ok: true }
}

/** 当前登录用的手机号，没有就是 null（拿邮箱注册的人就没有） */
export const currentPhone = (): string | null => current.session?.user.phone ?? null

/**
 * 把验证邮件再发一遍。
 *
 * 这是这一整块里最常按的那个按钮：邮件进垃圾箱、发信被限流、
 * 邮箱地址打错了 —— 三种都表现成「我没收到」。
 */
export async function resendConfirm(email: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim() })
  return error ? { ok: false, error: readableError(error.message) } : { ok: true }
}

/**
 * 退出登录：连本机那份缓存一起清掉。
 *
 * 为什么要清：这份数据属于那个账号，不属于这台手机。不清的话，
 * 退出之后「我的」页面还挂着上一个人的名字和角色 —— 而下一个人
 * 在这台手机上登录，看到的第一屏是别人的战绩。
 *
 * 四步的顺序是有讲究的：
 *
 *   1) 先把没推上去的推干净。第 3 步会清掉本机缓存，没推的就没了
 *   2) 再断掉同步。同步是「订阅整个 store 算差异」，同步开着的时候
 *      清空 store，差异算出来就是「这个人把所有东西都删了」，然后
 *      老老实实推上去，把云端所有人的数据一起抹掉 —— 「全部清空，
 *      重新开始」正是靠这个行为把云端一起清掉的，同一个机制用在
 *      退出登录上就是事故。tests 里有一条把这件事钉成了可执行的。
 *   3) 清本机缓存
 *   4) 最后才真的登出
 *
 * 说句老实的：2 和 3 就算写反了，今天也不会出事 —— stopSync 会在
 * 同一个 tick 里把攒着的那个防抖定时器清掉，推送根本没机会发出去。
 * 但那是运气不是设计，中间只要多一个 await 就不成立了。
 */
export async function signOut(): Promise<{ ok: true } | { ok: false; error: string }> {
  const flushed = await flushNow()
  if (!flushed.ok) return flushed

  stopSync()
  useApp.getState().resetAll()
  /*
   * 签好的那些动态照片链接也要清掉。
   *
   * 它们在有效期内是直接打得开的，而换一个人登录这台手机之后，
   * 他不该还能打开上一个人好友的照片。
   */
  clearSignCache()
  /*
   * 「看过哪几条 Story」也清掉 —— 同一条理由的另一半：换一个人登录
   * 这台手机，他看到的不该是一排已经变灰的圈，那是上一个人看的。
   */
  useSeen.getState().reset()
  await supabase?.auth.signOut()
  return { ok: true }
}

/**
 * 发一封重设密码的邮件。
 *
 * redirectTo 必须给全 —— 邮件里的链接跳回哪儿由它决定。默认会用后台
 * 那个 Site URL，而那个多半还是 localhost，点了直接死在一个不存在的
 * 地址上。origin + pathname 正好是 GitHub Pages 那个子路径的样子。
 *
 * 后台 URL Configuration 的 Redirect URLs 里也得有这个地址，
 * 否则 Supabase 会拒绝跳转 —— 这一条只能在后台配，代码里管不了。
 */
export async function sendPasswordReset(email: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: authRedirect(),
  })
  return error ? { ok: false, error: readableError(error.message) } : { ok: true }
}

/**
 * 设一个新密码。
 *
 * 只在「点邮件链接回来」那个临时会话里用得上：那时候人是登录着的，
 * 但手上没有可用的密码。设完把 recovering 关掉，界面回到正常。
 */
export async function setNewPassword(password: string): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const { error } = await supabase.auth.updateUser({ password })
  if (error) return { ok: false, error: readableError(error.message) }
  set({ ...current, recovering: false })
  scrubAuthParams()
  return { ok: true }
}

/**
 * 登录着的人改密码。
 *
 * -------------------------------------------------------------------
 * 为什么要先拿旧密码验一次
 *
 * Supabase 的 updateUser 不一定要求旧密码 —— 后台那个「Require
 * current password when updating」默认是关的。也就是说，**捡到一台
 * 没锁屏的手机就能把人家密码改掉**，然后原主人再也登不进自己的账号。
 *
 * 所以这一层自己验：先拿旧密码登一次，登得上才改。这样不管后台那个
 * 开关是开是关，行为都一样 —— 安全这件事不该取决于另一个系统里一个
 * 没人记得的勾。
 *
 * 那一次登录会换一个新会话，但还是同一个人，界面上看不出来。
 *
 * -------------------------------------------------------------------
 * 别的设备不会被踢下线
 *
 * 改完密码，另一台手机上已经登录的那个会话照样有效（Supabase 默认
 * 不吊销）。界面上写清楚了这一点 —— 以为改密码就等于把别人踢出去，
 * 是一个会让人放心得太早的误会。
 */
export async function changePassword(
  currentPassword: string,
  next: string,
): Promise<AuthResult> {
  if (!supabase) return { ok: false, error: noCloud() }
  const email = current.session?.user.email
  if (!email) return { ok: false, error: pick('先登录', 'Sign in first') }

  const { error: wrong } = await supabase.auth.signInWithPassword({
    email,
    password: currentPassword,
  })
  if (wrong) {
    /*
     * 这一句要单独说，不能走 readableError。
     *
     * 那边把 invalid login credentials 翻成「邮箱或密码不对」——
     * 在这一屏上邮箱压根没让人填，说它不对只会让人发懵。
     */
    if (/invalid login credentials/i.test(wrong.message)) {
      return { ok: false, error: pick('现在这个密码不对', 'That is not your current password') }
    }
    return { ok: false, error: readableError(wrong.message) }
  }

  const { error } = await supabase.auth.updateUser({ password: next })
  if (error) return { ok: false, error: readableError(error.message) }
  return { ok: true }
}

/** 放弃重设（比如链接过期了想重新来过） */
export function cancelRecovery(): void {
  set({ ...current, recovering: false })
  scrubAuthParams()
}

/**
 * 把地址上那截登录凭证抹掉。
 *
 * supabase 自己会清掉 hash，但 PKCE 那条路留下的是 ?code=…，它不管。
 * 留着的后果是刷新一次又被当成一次回调 —— 而那个令牌已经用掉了，
 * 于是每次刷新都弹一遍「重设密码」，还报链接失效。
 *
 * 时机很重要：只能在重设结束之后调。提前抹掉，supabase 还没来得及
 * 读，人就白点了那封邮件。
 */
function scrubAuthParams(): void {
  try {
    const url = new URL(location.href)
    let touched = false
    for (const k of ['code', 'error', 'error_code', 'error_description']) {
      if (url.searchParams.has(k)) {
        url.searchParams.delete(k)
        touched = true
      }
    }
    if (url.hash) {
      url.hash = ''
      touched = true
    }
    if (touched) history.replaceState(history.state, '', url.toString())
  } catch {
    /* 抹不掉也不影响用 */
  }
}
