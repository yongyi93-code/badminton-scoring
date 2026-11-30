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
 *
 * 算法在 supabase/functions/_shared/opening.ts（wallet-claim 用同一份）。
 * 这里不用 _shared/admin.ts 的 clubMatches：那个文件是给 Deno 的
 * （npm: 引用、Deno.env），Node 载不了，所以下面自己翻页。
 * ------------------------------------------------------------------ */

import { fileURLToPath } from 'node:url'
import type { Match } from '../supabase/functions/_shared/coins.ts'
import {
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
  upsert: (rows: unknown[], opts: { onConflict: string; ignoreDuplicates: boolean }) => {
    select: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  }
}
export type Client = { from: (table: string) => Query }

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

  const players = (await readAll(records(client, 'player'), '球员'))
    .map((r) => ({
      id: r.id,
      clubId: r.club_id,
      ownerId: typeof r.data?.ownerId === 'string' && r.data.ownerId ? r.data.ownerId : null,
    }))
    .filter((p) => p.ownerId)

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

  if (!apply) {
    log('')
    log('只看没写。负责人点头之后加 --apply 再跑一遍才真写进账本。')
    return { upTo, accounts: list.length, total, biggest, written: 0 }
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
  return { upTo, accounts: list.length, total, biggest, written }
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
