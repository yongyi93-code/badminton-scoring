/* ------------------------------------------------------------------ *
 * 一场球的金币记进账本
 *
 * 部署在 Supabase Edge Functions（Deno）。App 在一场比赛打完、作废、
 * 恢复之后各调一次：POST { matchId }，带调用者自己的登录令牌。
 * 返回 { entries: [{ uid, amount, ref }] } —— **只有这一次真写进去的行**。
 *
 * -------------------------------------------------------------------
 * 为什么账要在服务端算
 *
 * 金币以前只活在手机里，改一下本地存储就能给自己加钱。现在账本
 * （wallet_entries，见 supabase/033-wallet.sql）只有服务端写得进去。
 * 这个函数**不信请求体里的任何数字**：它只拿一个 matchId，回数据库
 * 把那个群的比赛全部读出来，用和 App 同一份规矩（_shared/coins.ts 的
 * replayMatches）重放一遍，自己算出每个人这一场该得多少。
 *
 * 所以谁来调都一样 —— 同群的任何一个人都可以替这一场结算，
 * 算出来的数不会因为是谁调的而变。门只有两道：你是谁（令牌）、
 * 你是不是这个群的人（club_members）。
 *
 * -------------------------------------------------------------------
 * 一笔一个 ref，所以调几遍都只记一次
 *
 *   <matchId>:<playerId>          这一场给这个球员的主人记的那一笔
 *   <matchId>:<playerId>:void     作废（或记录被删）时冲掉它
 *   <matchId>:<playerId>:unvoid   恢复时再记回去
 *
 * 账本上 (source, ref) 唯一。正数是普通的 insert … on conflict do nothing；
 * 负数一律走 wallet_debit（033），它在和花钱同一把锁里扣，**扣到 0 为止**
 * —— 余额永远不会变成负数。
 *
 * 冲账冲的是**账本里真记下的那个数**，不是重放现在算出来的数：
 * 记了 +30 就冲 −30（钱已经花掉一部分的话只冲得回剩下的）；
 * 加注输记了 −60（或者账上只有 20、只扣到 −20）就还回 +60（+20）。
 * 恢复同理：把作废那一笔真冲掉的数再记回去。
 *
 * 每个 ref 只能用一次，所以「恢复之后又作废」v1 不处理 ——
 * 写一条 errors 让管理员看见，账不动。
 *
 * -------------------------------------------------------------------
 * 什么时候什么都不写
 *
 *   wallet_config.start_at 是 null   钱包还没开张
 *   这一场在 start_at 之前打完        已经算进开户余额（opening_balance）里
 *   太快、友谊赛、没分出胜负、打折到 0  重放算出来本来就是 0
 *   球员没有 ownerId                  没有账号可记
 * ------------------------------------------------------------------ */

import { createClient } from 'npm:@supabase/supabase-js@2'
import { replayMatches, voided, type Match } from '../_shared/coins.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''

const describe = (e: unknown): string =>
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
 * 是 service_role。顺带它也是这个函数第一个要读的表。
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

async function getAdmin() {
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
      return client
    }
    tried.push(`${c.name} → ${error.message}`)
  }
  throw new Error(`手上的钥匙都读不到 wallet_config：${tried.join(' ; ')}`)
}

type Admin = Awaited<ReturnType<typeof getAdmin>>

/* ------------------------------------------------------------------ *
 * CORS（和 delete-me 同一个理由：这个函数自己验身份，预检落到它头上）
 * ------------------------------------------------------------------ */
const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
  })

type Entry = { uid: string; amount: number; ref: string }
type Ledger = Entry & { source: string }
type MatchRow = { id: string; club_id: string | null; deleted: boolean; data: Match }

const SOURCE = 'rally_match'

/**
 * 钱包从哪一刻开始算（毫秒）。null = 还没开张。
 *
 * 存的是 JSON：数字就是毫秒（和 endedAt 同一个刻度）；
 * 也认 ISO 字符串，部署时手填一个日期比算毫秒数顺手。
 */
async function startAt(admin: Admin): Promise<number | null> {
  const { data, error } = await admin
    .from('wallet_config')
    .select('value')
    .eq('key', 'start_at')
    .maybeSingle()
  if (error) throw new Error(`读 start_at 失败：${error.message}`)
  const v = (data as { value?: unknown } | null)?.value
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return null
}

/* ------------------------------------------------------------------ *
 * 两种写法：进钱是普通 insert，出钱走 wallet_debit
 * ------------------------------------------------------------------ */

/** 记一笔正数。撞上同一个 ref 就什么都不做，返回真写进去的那几行 */
async function credit(admin: Admin, rows: Entry[], note: Record<string, unknown>) {
  if (rows.length === 0) return []
  const { data, error } = await admin
    .from('wallet_entries')
    .upsert(
      rows.map((r) => ({ ...r, source: SOURCE, note })),
      { onConflict: 'source,ref', ignoreDuplicates: true },
    )
    .select('uid, amount, ref')
  if (error) throw new Error(`记账失败：${error.message}`)
  return ((data ?? []) as Entry[]).map((r) => ({ uid: r.uid, amount: r.amount, ref: r.ref }))
}

/**
 * 扣一笔（amount 是正数，表示要扣多少）。
 *
 * 真扣多少由 wallet_debit 在锁里定：min(要扣的, 余额)，0 就不写，
 * ref 已经有了也是 0。返回值就是真扣掉的数 —— 只有它 > 0 才算这一次写了一行。
 */
async function debit(
  admin: Admin,
  uid: string,
  amount: number,
  ref: string,
  note: Record<string, unknown>,
): Promise<Entry | null> {
  const { data, error } = await admin.rpc('wallet_debit', {
    p_uid: uid,
    p_amount: amount,
    p_source: SOURCE,
    p_ref: ref,
    p_note: note,
  })
  if (error) throw new Error(`扣账失败（${ref}）：${error.message}`)
  const took = Number(data ?? 0)
  return took > 0 ? { uid, amount: -took, ref } : null
}

/** 按正负分开走：正数 credit，负数 debit */
async function post(admin: Admin, rows: Entry[], note: Record<string, unknown>) {
  const out = await credit(admin, rows.filter((r) => r.amount > 0), note)
  for (const r of rows.filter((x) => x.amount < 0)) {
    const hit = await debit(admin, r.uid, -r.amount, r.ref, note)
    if (hit) out.push(hit)
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 「恢复之后又作废」：v1 不处理，写一条 errors
 *
 * errors.author 是 not null（默认 auth.uid()，服务端那里是空的），
 * 所以填调用者。指纹按 matchId 定，同一场撞几次在管理员那一屏收成一行。
 * 写不进去也不拦：这是一条提醒，不是账。
 * ------------------------------------------------------------------ */
async function logError(admin: Admin, uid: string, matchId: string, message: string) {
  console.error(message)
  const { error } = await admin.from('errors').insert({
    author: uid,
    message: message.slice(0, 500),
    route: 'wallet-settle',
    fingerprint: `wallet-settle:revoid:${matchId}`.slice(0, 64),
  })
  if (error) console.error('errors 也没写进去:', error.message)
}

/* ------------------------------------------------------------------ *
 * 这一场还算数的时候：照重放记账
 * ------------------------------------------------------------------ */
/**
 * 一页读多少场。
 *
 * PostgREST 每次最多回 max-rows 行（Supabase 默认 1000），多的**悄悄截掉、
 * 不报错** —— 一个打了一千多场的群就会只重放其中随便一截，MMR 和
 * 打折次数全错，记进账本的数也跟着错。所以按 id 排好一页一页读。
 *
 * 停在「读到空页」而不是「读到不满一页」：服务器的上限要是比这里的
 * PAGE 还小，每一页都「不满」，按不满就停的话第一页之后就全丢了。
 * 下一页从「已经拿到几行」接着读，所以上限是多少都不会漏。
 */
const PAGE = 1000

async function clubMatches(admin: Admin, clubId: string): Promise<Match[]> {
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

async function settleLive(
  admin: Admin,
  row: MatchRow,
  have: Map<string, Ledger>,
): Promise<Entry[]> {
  const matches = await clubMatches(admin, row.club_id as string)

  const outcome = replayMatches(matches).outcomes.get(row.id)
  const impacts = (outcome?.impacts ?? []).filter(
    (i) => i.coins !== 0 && !have.has(`${row.id}:${i.playerId}`),
  )
  if (impacts.length === 0) return []

  /* 球员 → 账号。没有 ownerId 的（代建的球友、注销了的）不记 */
  const { data: players, error: e2 } = await admin
    .from('records')
    .select('id, data')
    .eq('kind', 'player')
    .in('id', impacts.map((i) => i.playerId))
  if (e2) throw new Error(`读球员失败：${e2.message}`)
  const owner = new Map<string, string>()
  for (const p of (players ?? []) as { id: string; data: { ownerId?: string | null } }[]) {
    if (typeof p.data?.ownerId === 'string' && p.data.ownerId) owner.set(p.id, p.data.ownerId)
  }

  const rows: Entry[] = []
  for (const i of impacts) {
    const uid = owner.get(i.playerId)
    if (uid) rows.push({ uid, amount: i.coins, ref: `${row.id}:${i.playerId}` })
  }
  return post(admin, rows, { matchId: row.id })
}

Deno.serve(async (req) => {
  /* 预检要在验身份之前回 —— 它本来就不带 Authorization */
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    /* uid 只从令牌里拿，绝不从请求体里拿 */
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
    if (!token) return json({ error: '没带登录令牌' }, 401)

    const admin = await getAdmin()
    const { data: who, error: whoErr } = await admin.auth.getUser(token)
    const uid = who?.user?.id
    if (whoErr || !uid) return json({ error: '令牌认不出是谁' }, 401)

    const body = await req.json().catch(() => ({}))
    const matchId = body?.matchId
    if (typeof matchId !== 'string' || !matchId) return json({ error: '没给 matchId' }, 400)

    /* 被删的也要读得到 —— 删了正是要冲账的时候 */
    const { data: found, error: mErr } = await admin
      .from('records')
      .select('id, club_id, deleted, data')
      .eq('kind', 'match')
      .eq('id', matchId)
      .maybeSingle()
    if (mErr) throw new Error(`读这一场失败：${mErr.message}`)
    const row = found as MatchRow | null
    if (!row) return json({ error: '没有这一场' }, 404)

    /* 你是不是这个群的人 —— 和 005 的 is_club_member 同一句判断 */
    const { data: member, error: cErr } = row.club_id
      ? await admin
          .from('club_members')
          .select('user_id')
          .eq('club_id', row.club_id)
          .eq('user_id', uid)
          .maybeSingle()
      : { data: null, error: null }
    if (cErr) throw new Error(`查成员失败：${cErr.message}`)
    if (!member) return json({ error: '你不是这个群的人' }, 403)

    const start = await startAt(admin)
    if (start === null) return json({ entries: [] }, 200)

    /*
     * 这一场已经记过的几笔 —— 按 note.matchId 找，**不按现在场上是谁**。
     *
     * 打完的场次可以被「重开」再换人（SessionBoard 的 swapPlayer）：
     * 按现在的 teamA / teamB 拼 ref 的话，被换下去的那个人当初记的
     * +30 就再也找不到，作废、删除都冲不掉。每一笔 rally_match 都是
     * 这个函数写的，note 里一定有 matchId。
     */
    const { data: had, error: hErr } = await admin
      .from('wallet_entries')
      .select('uid, amount, ref, source')
      .eq('source', SOURCE)
      .filter('note->>matchId', 'eq', matchId)
    if (hErr) throw new Error(`读账本失败：${hErr.message}`)
    const have = new Map<string, Ledger>()
    for (const e of (had ?? []) as Ledger[]) have.set(e.ref, e)
    const bases = [...have.values()].filter(
      (e) => !e.ref.endsWith(':void') && !e.ref.endsWith(':unvoid'),
    )

    const gone = row.deleted || voided(row.data)
    const note = { matchId }
    const rows: Entry[] = []
    const revoided: string[] = []

    /*
     * 冲账和恢复只看账本里有没有那一笔，不看 endedAt / start_at：
     * 「重开」会把 endedAt 清掉，那之后再删掉这一场，照样得冲。
     * 开张之前的场次本来就没有那一笔，所以这里不会碰到它们。
     */
    for (const base of bases) {
      const v = have.get(`${base.ref}:void`)
      const u = have.get(`${base.ref}:unvoid`)
      if (gone && !v) {
        /* 作废：冲掉记下的那个数 */
        rows.push({ uid: base.uid, amount: -base.amount, ref: `${base.ref}:void` })
      } else if (gone && v && u) {
        revoided.push(base.ref)
      } else if (!gone && v && !u) {
        /* 恢复：把作废那一笔真冲掉的数记回去 */
        rows.push({ uid: base.uid, amount: -v.amount, ref: `${base.ref}:unvoid` })
      }
    }

    /* 一场只记一条，别按人头刷屏 */
    if (revoided.length > 0) {
      await logError(
        admin,
        uid,
        matchId,
        `wallet-settle: ${matchId} 恢复之后又作废了，v1 不处理（${revoided.join(', ')}）`,
      )
    }

    const entries = await post(admin, rows, note)
    /* 记新账才要看这一场是不是开张之后打完的 */
    const ended = row.data?.endedAt
    if (!gone && typeof ended === 'number' && ended >= start) {
      entries.push(...(await settleLive(admin, row, have)))
    }

    console.log('结算:', matchId, gone ? '（作废）' : '', JSON.stringify(entries))
    return json({ entries }, 200)
  } catch (e) {
    console.error('结算炸了:', describe(e))
    return json({ error: describe(e) }, 500)
  }
})
