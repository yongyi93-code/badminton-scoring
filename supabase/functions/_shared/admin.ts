/* ------------------------------------------------------------------ *
 * 钱包那几个 Edge Function 共用的服务端零件
 *
 * wallet-settle、wallet-buy（以后还有办公室那一个）都要：拿一把真的
 * 能写账本的钥匙、回 JSON、读一个群的全部比赛、往 errors 留一条。
 * 抄几份的话改一处漏一处，所以住在这里。
 *
 * 和 coins.ts 不同，这个文件引了 `npm:` 的 supabase-js —— 只有 Deno
 * 认得，所以 tsconfig 只把 coins.ts 收进 App 的类型检查，这个不收。
 * 测试里 `npm:` 被换成了假的（vite.config.ts 的 test.alias）。
 * ------------------------------------------------------------------ */

import { createClient } from 'npm:@supabase/supabase-js@2'
import type { Match } from './coins.ts'
import { isUuid, parseStartAt } from './opening.ts'
import { hashKey } from './office.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''

export const describe = (e: unknown): string =>
  e instanceof Error ? (e.stack ?? e.message) : JSON.stringify(e)

/* ------------------------------------------------------------------ *
 * 找一把真的能写账本的钥匙
 *
 * 和 delete-me 那一段同源：老项目注入 SUPABASE_SERVICE_ROLE_KEY，
 * 新项目注入 SUPABASE_SECRET_KEYS，可能两个都在而老的已停用。不猜，全试。
 *
 * 探针是 wallet_config：033 把它对 anon / authenticated 的表权限整个
 * revoke 掉了，拿错钥匙去读是**报错**（permission denied），不是
 * RLS 那种「返回空数组、不报错」—— 所以这一下读通了，才真说明手上
 * 是 service_role。
 * ------------------------------------------------------------------ */

function candidateKeys(): { name: string; key: string }[] {
  const out: { name: string; key: string }[] = []
  const seen = new Set<string>()
  const add = (name: string, key: unknown) => {
    if (typeof key !== 'string' || !key || seen.has(key)) return
    seen.add(key)
    out.push({ name, key })
  }

  add('SERVICE_ROLE_KEY', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))

  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')?.trim()
  if (raw) {
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        const parsed = JSON.parse(raw)
        const values: unknown[] = Array.isArray(parsed) ? parsed : Object.values(parsed)
        values.forEach((it, i) => {
          const k =
            typeof it === 'string'
              ? it
              : ((it as Record<string, unknown> | null)?.api_key ??
                 (it as Record<string, unknown> | null)?.key ??
                 (it as Record<string, unknown> | null)?.secret)
          add(`SECRET_KEYS[${i}]`, k)
        })
      } catch (e) {
        console.error('SECRET_KEYS 解析不了:', describe(e))
      }
    } else {
      raw.split(',').forEach((k, i) => add(`SECRET_KEYS[${i}]`, k.trim()))
    }
  }
  return out
}

let cached: ReturnType<typeof createClient> | null = null
let cachedKey = ''

export async function getAdmin() {
  if (cached) return cached
  const candidates = candidateKeys()
  if (candidates.length === 0) {
    throw new Error(
      '一把服务端钥匙都没有：SUPABASE_SERVICE_ROLE_KEY 和 SUPABASE_SECRET_KEYS 都是空的',
    )
  }
  const tried: string[] = []
  for (const c of candidates) {
    const client = createClient(SUPABASE_URL, c.key)
    /* 探针 = 只有 service_role 读得到的表。见上面为什么 */
    const { error } = await client.from('wallet_config').select('key').limit(1)
    if (!error) {
      console.log('用的钥匙:', c.name)
      cached = client
      cachedKey = c.key
      return client
    }
    tried.push(`${c.name} → ${error.message}`)
  }
  throw new Error(`手上的钥匙都读不到 wallet_config：${tried.join(' ; ')}`)
}

export type Admin = Awaited<ReturnType<typeof getAdmin>>

/* ------------------------------------------------------------------ *
 * CORS（和 delete-me 同一个理由：这些函数自己验身份，预检落到它们头上）
 * x-office-key 和 GET 是办公室那三个函数用的
 * ------------------------------------------------------------------ */
export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-office-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

export const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
  })

/** 令牌 → uid。认不出（没带、anon key、过期）返回 null。uid 绝不从请求体里拿 */
export async function callerUid(admin: Admin, req: Request): Promise<string | null> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data: who, error } = await admin.auth.getUser(token)
  return (!error && who?.user?.id) || null
}

/**
 * x-office-key → 这间办公室和它的主人。认不出（没带、不对）返回 null。
 *
 * 按 sha256 去 offices.key_hash 里找：库里没有钥匙本身，比较的也只是哈希。
 * 钥匙不进日志、不进错误信息。
 */
export async function officeOf(
  admin: Admin,
  req: Request,
): Promise<{ officeId: string; uid: string } | null> {
  const key = req.headers.get('x-office-key')
  if (!key) return null
  const { data, error } = await admin
    .from('offices')
    .select('id, owner_uid')
    .eq('key_hash', await hashKey(key))
    .maybeSingle()
  if (error) throw new Error(`查办公室失败：${error.message}`)
  const row = data as { id?: string; owner_uid?: string } | null
  return row?.id && row.owner_uid ? { officeId: row.id, uid: row.owner_uid } : null
}

/** 账上余额（wallet_balances 视图）。没有行就是 0 */
export async function balanceOf(admin: Admin, uid: string): Promise<number> {
  const { data, error } = await admin
    .from('wallet_balances')
    .select('balance')
    .eq('uid', uid)
    .maybeSingle()
  if (error) throw new Error(`读余额失败：${error.message}`)
  return Number((data as { balance?: number } | null)?.balance ?? 0)
}

/** 钱包从哪一刻开始算（毫秒）。null = 还没开张。存法见 opening.ts 的 parseStartAt */
export async function startAt(admin: Admin): Promise<number | null> {
  const { data, error } = await admin
    .from('wallet_config')
    .select('value')
    .eq('key', 'start_at')
    .maybeSingle()
  if (error) throw new Error(`读 start_at 失败：${error.message}`)
  return parseStartAt((data as { value?: unknown } | null)?.value)
}

/**
 * 这几个 uid 里哪些真有账号（auth.users）。
 *
 * 不是 uuid 样子的先挑掉（wallet_known_users 的参数是 uuid[]，混一个乱码
 * 整个调用就报错）。返回小写的 uuid —— 比的时候也用小写比。
 */
export async function knownUsers(admin: Admin, uids: string[]): Promise<Set<string>> {
  const want = [...new Set(uids.filter(isUuid).map((u) => u.toLowerCase()))]
  if (want.length === 0) return new Set()
  const { data, error } = await admin.rpc('wallet_known_users', { p_uids: want })
  if (error) throw new Error(`查账号失败：${error.message}`)
  return new Set(((data ?? []) as string[]).map((u) => String(u).toLowerCase()))
}

/* ------------------------------------------------------------------ *
 * 一个群的全部比赛（没删的）
 *
 * PostgREST 每次最多回 max-rows 行（Supabase 默认 1000），多的**悄悄截掉、
 * 不报错** —— 一个打了一千多场的群就会只重放其中随便一截，MMR 和
 * 打折次数全错。所以按 id 排好一页一页读。
 *
 * 停在「读到空页」而不是「读到不满一页」：服务器的上限要是比这里的
 * PAGE 还小，每一页都「不满」，按不满就停的话第一页之后就全丢了。
 * 下一页从「已经拿到几行」接着读，所以上限是多少都不会漏。
 * ------------------------------------------------------------------ */
const PAGE = 1000

export async function clubMatches(admin: Admin, clubId: string): Promise<Match[]> {
  const out: Match[] = []
  for (;;) {
    const { data, error } = await admin
      .from('records')
      .select('id, data')
      .eq('kind', 'match')
      .eq('club_id', clubId)
      .eq('deleted', false)
      .order('id')
      .range(out.length, out.length + PAGE - 1)
    if (error) throw new Error(`读比赛失败：${error.message}`)
    const page = (data ?? []) as { data: Match }[]
    if (page.length === 0) return out
    for (const r of page) out.push(r.data)
  }
}

/* ------------------------------------------------------------------ *
 * 往 errors 留一条给管理员看
 *
 * errors.author 是 not null（默认 auth.uid()，服务端那里是空的），
 * 所以填调用者。同一个指纹在管理员那一屏收成一行。
 * 写不进去也不拦：这是一条提醒，不是账。
 * ------------------------------------------------------------------ */
export async function logError(
  admin: Admin,
  uid: string,
  route: string,
  fingerprint: string,
  message: string,
) {
  console.error(message)
  const { error } = await admin.from('errors').insert({
    author: uid,
    message: message.slice(0, 500),
    route,
    fingerprint: fingerprint.slice(0, 64),
  })
  if (error) console.error('errors 也没写进去:', error.message)
}

/**
 * 替一个帐号拿一份登录（part time 点 link 用）：admin 生成一条 magic link 但不寄出，
 * 马上自己验掉，拿到 access / refresh token 交给他的手机。
 *
 * 验 link 用另一个不存会话的 client：在 admin 那个 client 上验，它自己就变成那个人了，
 * 之后的读写全都带着他的身份。
 */
export async function sessionFor(
  admin: Admin,
  email: string,
): Promise<{ access_token: string; refresh_token: string }> {
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const hashed = (data as { properties?: { hashed_token?: string } } | null)?.properties?.hashed_token
  if (error || !hashed) throw new Error(`生成登录失败：${error?.message ?? '没有 hashed_token'}`)
  const once = createClient(SUPABASE_URL, cachedKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const v = await once.auth.verifyOtp({ type: 'magiclink', token_hash: hashed })
  const session = v.data?.session
  if (v.error || !session) throw new Error(`验登录失败：${v.error?.message ?? '没有 session'}`)
  return { access_token: session.access_token, refresh_token: session.refresh_token }
}
