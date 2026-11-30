/* ------------------------------------------------------------------ *
 * 上线那一次：把每个人手上原来的金币搬进钱包（开户余额）
 *
 * 用法（在自己电脑的终端里，项目根目录）：
 *
 *   export SUPABASE_URL=https://<项目>.supabase.co
 *   export SUPABASE_SECRET_KEY=<secret key / service_role key>
 *   node scripts/wallet-opening.ts            # 只看不写：打印每个账号会拿到多少
 *   node scripts/wallet-opening.ts --apply    # 真写进 wallet_entries
 *
 * （Node 22.18+ 直接跑 .ts，不用装 tsx。）
 *
 * 钥匙**只从终端的环境变量读**，不读任何文件 —— 别把它写进 .env 或者
 * 这个仓库里。也认 SUPABASE_SERVICE_ROLE_KEY 这个名字（老项目）。
 * 钥匙不对的话第一步读 wallet_config 就报错（那张表只有 service_role 读得到）。
 *
 * -------------------------------------------------------------------
 * 先只看，把打印出来的「几个账号、最大一笔、总共多少」给负责人过目，
 * 点头了再 --apply。
 *
 *   · 算到哪一刻：wallet_config.start_at（开张时刻）之前打完的场次。
 *     那之后的场次归 wallet-settle 一场一场记，两边接得上，不会重复
 *   · start_at 还是 null（没开张）：只看可以，按「现在」算并且会说明；
 *     --apply 拒绝 —— 没有开张时刻，写进去的数和之后 settle 的接不上
 *   · 只给**现在有主**（ownerId）的球员；删了的球员、删了的场次不算
 *   · 一个球员一笔：source = opening_balance，ref = opening:<playerId>。
 *     (source, ref) 唯一，所以跑几遍都只记一次，第二遍写 0 行
 *   · 0 的那几笔也写：占住 ref，之后谁再认领这个球员（wallet-claim）都不会
 *     把开张之后 settle 已经记过的场次再算一遍
 *   · ownerId 不是 uuid、或者账号已经不存在（auth.users 里没有）：只看时列出来，
 *     --apply 跳过它们并报告 —— 账本的 uid 有外键，混一个进去整批都写不进
 *   · --apply 全部写完之后，最后一步把 wallet_config.opened 改成 true。
 *     App 问 wallet_is_open()（033）：start_at 填了**而且** opened 是 true，
 *     才开始用钱包；在那之前照旧用本地金币。中途失败不会改 opened
 *
 * -------------------------------------------------------------------
 * 上线顺序（严格照这个来）
 *
 *   1. SQL Editor 跑 supabase/033-wallet.sql → 034-catalog-rally.sql → 035-catalog-office.sql
 *   2. 部署六个函数：
 *        supabase functions deploy wallet-settle wallet-claim wallet-buy office-register
 *        supabase functions deploy office-earn office-wallet --no-verify-jwt
 *      （office-earn / office-wallet 只带 x-office-key，没有用户令牌；网关的
 *       「Verify JWT」开着会在进函数之前就拒掉 —— 所以这两个关掉它。函数自己
 *       用 x-office-key 验身份）
 *   3. 定开张时刻：update wallet_config set value = '<毫秒数或 ISO 时间>' where key = 'start_at'
 *   4. **马上**跑这个脚本：先只看，负责人点头，再 --apply（最后一步写 opened = true）
 *      start_at 到 --apply 之间打完的场次：那时结算什么都不记（还没有开户那一笔），
 *      --apply 之后的结算 / 登录补结会补上（upTo = start_at 挡不住它们）
 *   5. 这之后才合并、推 main（App 上线）
 *
 *   有了 wallet_is_open 这道门，App 先上线也不会出事（照旧用本地金币、走本地买），
 *   但顺序照上面走最省心。
 *
 *
 * 算法在 supabase/functions/_shared/opening.ts（wallet-claim 用同一份）。
 * 这里不用 _shared/admin.ts 的 clubMatches：那个文件是给 Deno 的
 * （npm: 引用、Deno.env），Node 载不了，所以下面自己翻页。
 * ------------------------------------------------------------------ */

import { fileURLToPath } from 'node:url'
import type { Match } from '../supabase/functions/_shared/coins.ts'
import {
  isUuid,
  OPENING_SOURCE,
  openingBalances,
  openingRef,
  parseStartAt,
} from '../supabase/functions/_shared/opening.ts'

/* supabase-js 的 client 里这里用得到的那一点（测试塞假的进来） */
type Query = {
  select: (cols: string) => Query
  eq: (col: string, v: unknown) => Query
  order: (col: string) => Query
  range: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  maybeSingle: () => PromiseLike<{ data: unknown; error: { message: string } | null }>
  upsert: (rows: unknown[], opts: { onConflict: string; ignoreDuplicates: boolean }) => PromiseLike<{
    data: unknown
    error: { message: string } | null
  }> & {
    select: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  }
}
export type Client = {
  from: (table: string) => Query
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>
}

type RecordRow = { id: string; club_id: string | null; data: Record<string, unknown> | null }

/**
 * 一页一页读到空页为止。PostgREST 每次最多回 max-rows 行、多的悄悄截掉，
 * 所以和 clubMatches 同一个读法：按 id 排、从「已经拿到几行」接着读。
 */
const PAGE = 1000
async function readAll(build: () => Query, what: string): Promise<RecordRow[]> {
  const out: RecordRow[] = []
  for (;;) {
    const { data, error } = await build()
      .order('id')
      .range(out.length, out.length + PAGE - 1)
    if (error) throw new Error(`读${what}失败：${error.message}`)
    const page = (data ?? []) as RecordRow[]
    if (page.length === 0) return out
    out.push(...page)
  }
}

const records = (client: Client, kind: string, clubId?: string) => () => {
  let q = client.from('records').select('id, club_id, data').eq('kind', kind).eq('deleted', false)
  if (clubId) q = q.eq('club_id', clubId)
  return q
}

export type OpeningSummary = {
  upTo: number
  accounts: number
  total: number
  biggest: number
  written: number
  /** ownerId 不是 uuid、或账号已经不存在的那几个（球员 id → ownerId），没写 */
  skipped: { playerId: string; ownerId: string }[]
}

/** 这几个 uid 里 auth.users 真有的（小写）。不是 uuid 的先挑掉 */
async function knownUsers(client: Client, uids: string[]): Promise<Set<string>> {
  const want = [...new Set(uids.filter(isUuid).map((u) => u.toLowerCase()))]
  const out = new Set<string>()
  for (let i = 0; i < want.length; i += 500) {
    const { data, error } = await client.rpc('wallet_known_users', { p_uids: want.slice(i, i + 500) })
    if (error) throw new Error(`查账号失败（033 的 wallet_known_users 在不在？）：${error.message}`)
    for (const u of (data ?? []) as string[]) out.add(String(u).toLowerCase())
  }
  return out
}

export async function runOpening(
  client: Client,
  { apply, now, log }: { apply: boolean; now: number; log: (line: string) => void },
): Promise<OpeningSummary> {
  const { data: cfg, error: cErr } = await client
    .from('wallet_config')
    .select('value')
    .eq('key', 'start_at')
    .maybeSingle()
  if (cErr) throw new Error(`读 wallet_config 失败（钥匙是不是 service_role 的？）：${cErr.message}`)
  const start = parseStartAt((cfg as { value?: unknown } | null)?.value)
  if (start === null && apply) {
    throw new Error('wallet_config.start_at 还是 null（钱包没开张），不写。先定好开张时刻再 --apply')
  }
  const upTo = start ?? now
  log(
    start === null
      ? `start_at 还是 null（钱包没开张）：先按现在 ${new Date(upTo).toISOString()} 算给你看，--apply 会拒绝`
      : `算到 start_at = ${new Date(upTo).toISOString()} 之前打完的场次`,
  )

  const owned = (await readAll(records(client, 'player'), '球员'))
    .map((r) => ({
      id: r.id,
      clubId: r.club_id,
      ownerId: typeof r.data?.ownerId === 'string' && r.data.ownerId ? r.data.ownerId : null,
    }))
    .filter((p) => p.ownerId)

  /* 账号不存在的不算进去：列出来、--apply 跳过 */
  const known = await knownUsers(client, owned.map((p) => p.ownerId as string))
  const players = owned.filter((p) => known.has((p.ownerId as string).toLowerCase()))
  const skipped = owned
    .filter((p) => !known.has((p.ownerId as string).toLowerCase()))
    .map((p) => ({ playerId: p.id, ownerId: p.ownerId as string }))

  const avatars = new Map<string, { spent?: number }>()
  for (const r of await readAll(records(client, 'avatar'), '角色')) {
    avatars.set(r.id, (r.data ?? {}) as { spent?: number })
  }

  const clubs = [...new Set(players.map((p) => p.clubId).filter((c): c is string => !!c))]
  const matchesByClub = new Map<string, Match[]>()
  for (const c of clubs) {
    const rows = await readAll(records(client, 'match', c), `群 ${c} 的比赛`)
    matchesByClub.set(c, rows.map((r) => r.data as unknown as Match))
  }

  const byUid = openingBalances(players, matchesByClub, avatars, upTo)
  const list = [...byUid].sort((a, b) => b[1].amount - a[1].amount)
  const total = list.reduce((s, [, v]) => s + v.amount, 0)
  const biggest = list[0]?.[1].amount ?? 0

  log('')
  log('账号                                   金币   球员')
  for (const [uid, v] of list) {
    const per = Object.entries(v.perPlayer)
      .map(([pid, n]) => `${pid}=${n}`)
      .join(', ')
    log(`${uid.padEnd(36)} ${String(v.amount).padStart(6)}   ${per}`)
  }
  log('')
  log(`账号数：${list.length}`)
  log(`最大一笔：${biggest}`)
  log(`总共：${total}`)
  if (skipped.length > 0) {
    log('')
    log(`账号不存在（或 ownerId 不是 uuid）、${apply ? '跳过没写' : '--apply 会跳过'}的球员：${skipped.length} 个`)
    for (const k of skipped) log(`  ${k.playerId}  ownerId = ${k.ownerId.slice(0, 40)}`)
  }

  if (!apply) {
    log('')
    log('只看没写。负责人点头之后加 --apply 再跑一遍才真写进账本。')
    return { upTo, accounts: list.length, total, biggest, written: 0, skipped }
  }

  const rows = list.flatMap(([uid, v]) =>
    Object.entries(v.perPlayer).map(([playerId, amount]) => ({
      uid,
      amount,
      source: OPENING_SOURCE,
      ref: openingRef(playerId),
      note: { playerId, upTo },
    })),
  )
  let written = 0
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await client
      .from('wallet_entries')
      .upsert(rows.slice(i, i + 500), { onConflict: 'source,ref', ignoreDuplicates: true })
      .select('ref')
    if (error) throw new Error(`写账本失败（已写 ${written} 行）：${error.message}`)
    written += ((data ?? []) as unknown[]).length
  }
  log('')
  log(`写进账本 ${written} 行（共 ${rows.length} 个球员；已经有的不重复写）`)

  /* 全部写完才开门：App 看到 wallet_is_open() = true 才开始用钱包 */
  const { error: oErr } = await client
    .from('wallet_config')
    .upsert([{ key: 'opened', value: true }], { onConflict: 'key', ignoreDuplicates: false })
  if (oErr) throw new Error(`开户余额写完了，但 wallet_config.opened 没改成 true：${oErr.message}`)
  log('wallet_config.opened = true —— App 从现在起用钱包')
  return { upTo, accounts: list.length, total, biggest, written, skipped }
}

async function main() {
  const apply = process.argv.includes('--apply')
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('先在终端里设好 SUPABASE_URL 和 SUPABASE_SECRET_KEY（见文件开头），不读文件')
    process.exit(1)
  }
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as Client
  await runOpening(client, { apply, now: Date.now(), log: (s) => console.log(s) })
}

/* 直接跑才连库；测试 import 它只拿 runOpening */
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
