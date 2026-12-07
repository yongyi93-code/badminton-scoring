import { useSyncExternalStore } from 'react'
import { lang, onLangChange, pick } from './i18n'
import type { Session } from '@/types'
import { supabase } from './supabase'

/* ------------------------------------------------------------------ *
 * 开局提醒（Web Push）
 *
 * 别人开了球局，你手机上直接弹一条 —— 不用打开 App 才发现。
 *
 * 三方接力，缺一不可：
 *   1. 这里：向浏览器要一个订阅（endpoint + 两把公钥），存进 Supabase
 *   2. 数据库：records 里新增一条 kind='session' 时触发 Webhook
 *   3. Edge Function：拿着 VAPID 私钥，把消息推给所有订阅
 *
 * iOS 的硬限制：必须是「加到主屏幕」的那个图标打开才有 PushManager，
 * Safari 标签页里根本没有这个能力。所以判断不能只看 API 在不在，
 * 还要把「你得先加到主屏幕」这句话说出来 —— 不然用户点了没反应，
 * 只会以为坏了。
 * ------------------------------------------------------------------ */

/** 打进前端的公钥。公开的：它的作用只是让推送服务认得出是谁发的 */
const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY ?? ''

export type PushState =
  /** 这个浏览器根本没有推送能力（iOS 上没加到主屏幕就是这个） */
  | 'unsupported'
  /** 后端没配 VAPID 公钥，功能整个不出现 */
  | 'off'
  | 'idle'
  | 'on'
  /** 用户点过「不允许」。这个状态下再问也弹不出来了，只能去系统设置改 */
  | 'denied'

/** 装成 PWA 打开的（iOS 用 navigator.standalone，其余看 display-mode） */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const nav = navigator as Navigator & { standalone?: boolean }
  return (
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  )
}

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

export const pushConfigured = () => VAPID_PUBLIC_KEY.length > 0

/* ------------------------------------------------------------------ *
 * 状态：给界面用，开关一动就重渲染
 * ------------------------------------------------------------------ */

let state: PushState = 'idle'
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())
const setState = (next: PushState) => {
  state = next
  emit()
}

export function usePushState(): PushState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    () => state,
    () => 'idle' as PushState,
  )
}

/* ------------------------------------------------------------------ *
 * 等 Service Worker 就绪，但不会等到天荒地老
 * ------------------------------------------------------------------ */

/**
 * navigator.serviceWorker.ready 有一个很坑的性质：
 * **没有注册过 Service Worker 的时候，它既不 resolve 也不 reject，
 * 就那样一直挂着。**
 *
 * 于是 await 它的那段代码整个停住 —— try/catch 抓不到（没有异常），
 * 界面上那个按钮永远停在「稍等…」，既没成功也没失败，也说不出为什么。
 * 线上真的这样卡住过一次：点完「检查更新」再来点这个开关。
 * 「检查更新」做的第一件事正是把 Service Worker 注销掉（见 update.ts
 * 的 wipeCaches），而注销之后新的还没注册上，ready 就永远等下去。
 *
 * 所以不直接 await 它，给它一个上限。等不到就当没就绪，
 * 让调用方说一句人话，而不是让人对着一个不动的按钮。
 */
/*
 * 上限定成 45 秒，不是随手写的。
 *
 * ready 要等的是「Service Worker 装完了」，而装完 = 把整个离线包
 * 下载一遍 —— 这个 App 的预缓存是 209 个文件、3.4 MB。手机数据
 * 网络下超过十几秒是常事。
 *
 * 第一版写的 8 秒，正好卡在「装到一半」那个区间：提示跳出来说
 * 「后台服务没起来，重启 App」，而它其实好好地在下载。那句话把人
 * 指去做一件没用的事，比不说还糟。
 */
export const SW_WAIT_MS = 45_000

/**
 * 现在是哪种情况。分清楚了才说得出该干什么：
 *
 *   ready       装好了，能用
 *   installing  正在装（多半是刚「检查更新」完，在下那 3.4 MB）
 *   none        一个注册都没有 —— 这个才是真的要重启 App
 *
 * getRegistration 和 ready 不一样：它立刻返回，不等装完。
 */
export type SwStatus = 'ready' | 'installing' | 'none'

export async function swStatus(): Promise<SwStatus> {
  try {
    const reg = await navigator.serviceWorker.getRegistration()
    if (!reg) return 'none'
    return reg.active ? 'ready' : 'installing'
  } catch {
    return 'none'
  }
}

export async function readyOrNull(
  ready: Promise<ServiceWorkerRegistration>,
  waitMs = SW_WAIT_MS,
): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      ready,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs)
      }),
    ])
  } catch {
    /* ready 按规范不会 reject，但真 reject 了也当成「没就绪」 */
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 等不到时说哪一句 —— 两种情况的出路完全不同，不能合成一句。
 *
 * 正在装：什么都不用做，等一会儿再点就行。
 * 一个注册都没有：那才是真的要把 App 重开。
 */
async function swNotReady(): Promise<string> {
  const st = await swStatus()
  if (st === 'installing') {
    return pick(
      '离线包还在下载（大概 3 MB），下完就能开。等半分钟再点一次。',
      'The offline bundle is still downloading (about 3 MB). Wait half a minute and tap again.',
    )
  }
  return pick(
    'App 的后台服务没起来。把 App 从后台完全划掉，重新打开一次再试。',
    'The app’s background service is not running. Fully close the app and reopen it, then try again.',
  )
}

/** 启动时问一次现在是什么状态 */
export async function initPush(): Promise<void> {
  if (!pushConfigured()) return setState('off')
  if (!pushSupported()) return setState('unsupported')
  if (Notification.permission === 'denied') return setState('denied')
  try {
    /* 启动时等不到就当「还没开」，不卡住整个「我的」那一屏 */
    const reg = await readyOrNull(navigator.serviceWorker.ready)
    if (!reg) return setState('idle')
    const sub = await reg.pushManager.getSubscription()
    setState(sub ? 'on' : 'idle')
  } catch {
    setState('idle')
  }
}

/* ------------------------------------------------------------------ *
 * 订阅 / 退订
 * ------------------------------------------------------------------ */

/**
 * base64url 的公钥转成 pushManager 要的字节数组。
 *
 * 这一步看着多余，但 applicationServerKey 只吃 Uint8Array 或 ArrayBuffer，
 * 直接塞字符串会抛一个跟原因八竿子打不着的 InvalidCharacterError。
 */
function urlBase64ToBuffer(base64: string): ArrayBuffer {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/')
  const raw = atob(padded)
  const buf = new ArrayBuffer(raw.length)
  const view = new Uint8Array(buf)
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i)
  return buf
}

export type PushResult = { ok: true } | { ok: false; error: string }

/**
 * 把数据库那边的报错说成人话。
 *
 * 推送要装两半：前端这半跟着 App 自动更新，后台那张表得有人手动建。
 * 两半之间必然有一段时间对不上 —— 那段时间里点「打开」，
 * 原样抛一句 relation does not exist 出来，除了写代码的人没人看得懂。
 */
function readableDbError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('does not exist') || m.includes('schema cache')) {
    return pick(
      '云端还没建订阅表 —— 去 Supabase 后台把 002-push.sql 跑一遍',
      'The subscription table does not exist yet — run 002-push.sql in Supabase',
    )
  }
  /*
   * 这两句必须分开说。
   *
   * 授权（grant）和策略（policy）是两道不同的门，Postgres 报出来的
   * 错却很像。合成一句「grant 那句没跑到」的代价是真发生过的：
   * 那次实际上是策略的问题，而这句话把人指去查授权，查了半天全都
   * 正常，线索就断在这里。
   */
  if (m.includes('permission denied')) {
    return pick(
      '数据库不让碰订阅表 —— 002-push.sql 里的 grant 那几句没跑全，重跑一遍',
      'The database refused access — the grant lines in 002-push.sql did not all run; re-run it',
    )
  }
  if (m.includes('row-level security')) {
    return pick(
      '订阅表的策略挡住了 —— 重跑一遍 002-push.sql（多半是缺了 user_id 那一列）',
      'A row-level security policy blocked it — re-run 002-push.sql (the user_id column is probably missing)',
    )
  }
  return message
}

export async function enablePush(playerId: string | null): Promise<PushResult> {
  if (!pushConfigured()) {
    return { ok: false, error: pick('还没配推送', 'Push is not set up') }
  }
  if (!pushSupported()) {
    return {
      ok: false,
      error: isStandalone()
        ? pick('这台手机的浏览器不支持推送', 'This browser cannot do push notifications')
        : pick(
            'iPhone 上要先把 RALLY 加到主屏幕，从那个图标打开才收得到通知',
            'On iPhone, add RALLY to your Home Screen first — notifications only work from that icon',
          ),
    }
  }

  try {
    const permission = await Notification.requestPermission()
    if (permission === 'denied') {
      setState('denied')
      return {
        ok: false,
        error: pick(
          '通知被拒了。去手机设置里找到 RALLY，把通知打开',
          'Notifications are blocked. Turn them on for RALLY in your phone settings.',
        ),
      }
    }
    if (permission !== 'granted') {
      return { ok: false, error: pick('没有允许通知', 'Notifications were not allowed') }
    }

    const reg = await readyOrNull(navigator.serviceWorker.ready)
    if (!reg) return { ok: false, error: await swNotReady() }
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        // 必须 true：只在有事时才推，浏览器不允许静默推送
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBuffer(VAPID_PUBLIC_KEY),
      }))

    const json = sub.toJSON()
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, error: pick('订阅信息不完整', 'The subscription came back incomplete') }
    }

    if (supabase) {
      /*
       * endpoint 当主键：同一台手机重复开关不会堆出一堆行，
       * 而换了手机就是另一个 endpoint，两台都收得到。
       */
      const { error } = await supabase.from('push_subscribers').upsert(
        {
          endpoint: json.endpoint,
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
          player_id: playerId,
          /*
           * 这台设备用哪种语言。服务端发通知时照着它挑话说。
           *
           * 语言存在 localStorage 里，服务端没有别的办法知道 ——
           * 只能在订阅的时候一起报上去。切语言时也要跟着改，
           * 见下面的 syncPushLang。
           */
          lang: lang(),
        },
        { onConflict: 'endpoint' },
      )
      if (error) return { ok: false, error: readableDbError(error.message) }
    }

    setState('on')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function disablePush(): Promise<PushResult> {
  try {
    const reg = await readyOrNull(navigator.serviceWorker.ready)
    if (!reg) return { ok: false, error: await swNotReady() }
    const sub = await reg.pushManager.getSubscription()
    if (sub) {
      /*
       * 先删库里那条再退订。
       *
       * 反过来的话，退订成功但删库失败，那条订阅就永远留在库里 ——
       * 服务端每次开局都会往一个已经失效的 endpoint 上推，
       * 推不动也没人知道。
       */
      if (supabase) {
        await supabase.from('push_subscribers').delete().eq('endpoint', sub.endpoint)
      }
      await sub.unsubscribe()
    }
    setState('idle')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/* ------------------------------------------------------------------ *
 * 开局了，通知群里其他人
 *
 * notify-session 那个 Edge Function 一直都在，它当初设计成由数据库
 * Webhook 触发 —— 而那个 Webhook 从来没有人去后台建过。于是整条链路
 * 缺了最中间一环：函数写好了、订阅存着了、就是没有任何东西去调它。
 * 症状就是「开局了，谁也没收到通知」，而且哪儿都不报错。
 *
 * 改成开局的人自己调一次。这条路有三个好处：
 *   · 不用去后台点一次配置，装一次就是装好了
 *   · 能在这边写测试盯着（Webhook 那条在代码里看不见）
 *   · 立刻发，不用等数据库那一跳
 *
 * 那个函数收 `body.record ?? body`，所以直接把这一行原样递过去就行，
 * 函数一个字都不用改。
 *
 * 推不出去绝不能影响开局：断网、函数没部署、密钥没配，任何一种都只是
 * 「这次没人收到通知」，而球还是要打的。所以整段包着，出错只记一行日志。
 * ------------------------------------------------------------------ */
export async function notifyNewSession(session: Session): Promise<void> {
  if (!supabase) return
  try {
    await supabase.functions.invoke('notify-session', {
      body: { kind: 'session', id: session.id, data: session },
    })
  } catch (e) {
    // 只记不抛 —— 通知发不出去是小事，开不了局是大事
    console.warn('开局提醒没发出去:', e)
  }
}

/* ------------------------------------------------------------------ *
 * 开局的人把某人直接拉进了局：通知被拉的那一个人
 *
 * 服务端（notify-social 的 'added' 那一支）只认两个 id，其余回数据库
 * 核对：这一场在不在、你是不是开局的人、他是不是在名单上。所以要先把
 * 名单推上云端（flushNow），不然它查到的还是没有他的那份，会拒掉。
 *
 * flushNow 用动态 import：sync 那边 import 了整个 store，这个文件被
 * 很多地方引用，静态引进来会把同步链路拖进每一个用到推送的模块。
 *
 * 推不出去不影响加人 —— 他已经在名单上了，打开 App 就看得到。
 * ------------------------------------------------------------------ */
export async function notifyAddedToSession(sessionId: string, playerIds: string[]): Promise<void> {
  if (!supabase || playerIds.length === 0) return
  try {
    const { flushNow } = await import('./sync')
    await flushNow()
    await Promise.all(
      playerIds.map((player) =>
        supabase!.functions.invoke('notify-social', {
          body: { kind: 'added', id: sessionId, player },
        }),
      ),
    )
  } catch (e) {
    console.warn('「你被加进球局」的提醒没发出去:', e)
  }
}

/**
 * 语言换了，把订阅上那一栏也改过来。
 *
 * 不改的话，一个把界面切成英文的人照样收中文通知 —— 而他多半
 * 不会想到「通知的语言」和「界面的语言」是两处存的。
 *
 * 失败了不声张：这是一件背景里的小事，为它弹一句错只会让人
 * 以为切语言没成功。下次开关推送时也会顺手带上正确的值。
 */
let watchingLang = false

/**
 * 挂上「语言一变就同步」。在 App 启动时调一次就够。
 *
 * 挂在这里而不是某个组件的 effect 里：这件事和界面没关系，
 * 而组件挂载卸载的时机是另一回事。
 */
export function watchLangForPush(): void {
  if (watchingLang) return
  watchingLang = true
  onLangChange(() => void syncPushLang())
}

export async function syncPushLang(): Promise<void> {
  if (!supabase || !pushSupported()) return
  try {
    const reg = await readyOrNull(navigator.serviceWorker.ready)
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await supabase
      .from('push_subscribers')
      .update({ lang: lang() })
      .eq('endpoint', sub.endpoint)
  } catch (e) {
    console.warn('通知语言没同步上去:', e)
  }
}
