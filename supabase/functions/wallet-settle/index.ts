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
 *   <matchId>:<playerId>@<endedAt>          这一场「这一次打完」给这个球员的主人记的那一笔
 *   …@<endedAt>:void   / :unvoid           作废（或记录被删、被重开）时冲掉它 / 恢复时再记回去
 *   …@<endedAt>:void2  / :unvoid2  …       第二轮作废 / 恢复（恢复之后又作废），依此类推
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
 * -------------------------------------------------------------------
 * 为什么 ref 里带 endedAt（「这一次打完」）
 *
 * 打完的场次可以被「重开」（SessionBoard 的 reopenMatch：清掉 endedAt），
 * 改比分、换人（swapPlayer），再打完一次（新的 endedAt）。ref 只按
 * matchId:playerId 的话，再打完时原来那几笔都「已经有了」：赢家翻了
 * 两边都留着 +30，加注输的人换了，原来那个照样 −60、新输家一分不扣，
 * 每换一个人就多一个人拿钱。
 *
 * 所以每一笔都挂在它来自的那一次打完上。每次调用：
 *
 *   现在这一次 = 没作废、没删、status 是 done、有 endedAt → 那个 endedAt；否则没有
 *   账本里别的「那一次」的每一笔（重开了、作废了、删了、又打完一次）→ 冲掉
 *   是现在这一次、而且被冲掉过的                             → 记回去（恢复）
 *   现在这一次还没记的                                       → 照重放记
 *
 * 「还在不在账上」看这一笔冲过几次、记回过几次：一样多就在，冲的多一次就不在。
 *
 * -------------------------------------------------------------------
 * 什么时候什么都不写
 *
 *   wallet_config.start_at 是 null   钱包还没开张
 *   这一场在 start_at 之前打完        已经算进开户余额（opening_balance）里
 *   太快、友谊赛、没分出胜负、打折到 0  重放算出来本来就是 0
 *   球员没有 ownerId                  没有账号可记
 *   ownerId 不是 uuid / 账号不存在了  跳过，留一条 errors（不能让一个坏球员拖垮整场）
 *   球员不在这一场所在的群            别的群的人在自己群里编一场「加注输」点名
 *                                     别人的球员，不能扣到那个人头上
 *   球员**还没有**开户那一笔          还没认领（wallet-claim）。认领会把到那一刻
 *                                     为止的全部场次一起算进去 —— 这里先记的话，
 *                                     认领时再算一次就重复了。所以先不记，认领补上；
 *                                     认领之后才推上来的场次，之后的结算 / 补结照常记
 *   球员的开户余额已经算过这一场      见 openingState
 * ------------------------------------------------------------------ */

import { replayMatches, voided, type Match } from '../_shared/coins.ts'
import { OPENING_SOURCE, openingRef } from '../_shared/opening.ts'
import {
  callerUid,
  clubMatches,
  describe,
  getAdmin,
  json,
  knownUsers,
  logError,
  startAt,
  CORS,
  type Admin,
} from '../_shared/admin.ts'

type Entry = { uid: string; amount: number; ref: string }
type Ledger = Entry & { source: string }
type MatchRow = { id: string; club_id: string | null; deleted: boolean; data: Match }

const SOURCE = 'rally_match'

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
 * 读 ref：哪一笔、哪一次打完、冲了 / 记回了第几轮
 * ------------------------------------------------------------------ */

/** <matchId>:<playerId>@<endedAt>[:void|:unvoid[N]] */
const REF = /^(.*@[^:@]+)(?::(void|unvoid)(\d*))?$/

type Base = {
  entry: Ledger
  /** 这一笔来自哪一次打完（ref 里 @ 后面那一段） */
  gen: string
  voids: Map<number, Ledger>
  unvoids: Map<number, Ledger>
}

const suffix = (kind: 'void' | 'unvoid', n: number) => `:${kind}${n === 1 ? '' : n}`

/** 把这一场记过的几笔按「哪一笔」归好 */
function groupLedger(had: Ledger[]): Map<string, Base> {
  const out = new Map<string, Base>()
  const extras: { base: string; kind: string; n: number; e: Ledger }[] = []
  for (const e of had) {
    const m = REF.exec(e.ref)
    if (!m) continue
    if (!m[2]) {
      out.set(m[1], {
        entry: e,
        gen: m[1].slice(m[1].lastIndexOf('@') + 1),
        voids: new Map(),
        unvoids: new Map(),
      })
    } else {
      extras.push({ base: m[1], kind: m[2], n: m[3] ? Number(m[3]) : 1, e })
    }
  }
  for (const x of extras) {
    const b = out.get(x.base)
    if (!b) continue
    ;(x.kind === 'void' ? b.voids : b.unvoids).set(x.n, x.e)
  }
  return out
}

/**
 * 这一笔现在该冲、该记回，还是不动。
 *
 * 冲了 k 次、记回了 j 次：k = j 在账上，k = j + 1 不在。
 *   在账上、但不该在（不是现在这一次）→ 第 k+1 次冲：冲掉这一笔现在净剩的数
 *   不在账上、但该在（就是现在这一次）→ 第 k 次记回：把第 k 次真冲掉的数记回去
 */
function reconcile(b: Base, live: boolean): Entry | null {
  const k = b.voids.size
  const j = b.unvoids.size
  const on = k === j
  if (on && !live) {
    let held = b.entry.amount
    for (const v of b.voids.values()) held += v.amount
    for (const u of b.unvoids.values()) held += u.amount
    if (held === 0) return null
    return { uid: b.entry.uid, amount: -held, ref: `${b.entry.ref}${suffix('void', k + 1)}` }
  }
  if (!on && live) {
    const v = b.voids.get(k)
    if (!v || v.amount === 0) return null
    return { uid: b.entry.uid, amount: -v.amount, ref: `${b.entry.ref}${suffix('unvoid', k)}` }
  }
  return null
}

/**
 * 球员的开户那一笔（opening:<playerId>，见 _shared/opening.ts）。
 *
 *   open     有这一笔：可以照常记
 *   covered  有，而且已经算过这一场：
 *              · wallet-claim 写的带 note.matchIds —— 只认这几场。认领那一刻还没推上来的
 *                场次（别人的手机晚同步、手机时钟比服务器慢）endedAt 可能早于 upTo，
 *                但认领没看见它，得照常记，按 upTo 挡就永远丢了
 *              · 上线脚本写的没有 matchIds，按 note.upTo：那之前打完的都在里面
 *                （它的 upTo 就是 start_at，本来就挡在外面）
 *   没有     还没认领：**不记**。认领（wallet-claim）把到那一刻为止的全部场次
 *            一起算进开户余额，这里先记了，认领时就再算一次
 */
async function openingState(
  admin: Admin,
  playerIds: string[],
  matchId: string,
  endedAt: number,
): Promise<Map<string, 'open' | 'covered'>> {
  const out = new Map<string, 'open' | 'covered'>()
  if (playerIds.length === 0) return out
  const { data, error } = await admin
    .from('wallet_entries')
    .select('ref, note')
    .eq('source', OPENING_SOURCE)
    .in('ref', playerIds.map(openingRef))
  if (error) throw new Error(`读开户余额失败：${error.message}`)
  type Note = { playerId?: unknown; upTo?: unknown; matchIds?: unknown }
  for (const e of (data ?? []) as { ref: string; note?: Note | null }[]) {
    const pid = playerIds.find((p) => openingRef(p) === e.ref)
    if (!pid) continue
    const { upTo, matchIds } = e.note ?? {}
    const hit = Array.isArray(matchIds)
      ? matchIds.includes(matchId)
      : typeof upTo === 'number' && endedAt < upTo
    out.set(pid, hit ? 'covered' : 'open')
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 这一场还算数的时候：照重放记「这一次打完」的账
 * ------------------------------------------------------------------ */
async function settleLive(
  admin: Admin,
  row: MatchRow,
  gen: string,
  have: Map<string, Base>,
  caller: string,
): Promise<Entry[]> {
  const clubId = row.club_id as string
  const matches = await clubMatches(admin, clubId)
  const refOf = (pid: string) => `${row.id}:${pid}@${gen}`

  const outcome = replayMatches(matches).outcomes.get(row.id)
  const impacts = (outcome?.impacts ?? []).filter(
    (i) => i.coins !== 0 && !have.has(refOf(i.playerId)),
  )
  if (impacts.length === 0) return []

  /*
   * 球员 → 账号。只认**这个群**的球员：别的群的人可以在自己群里编一场
   * 「加注输」、名单里写上别人的球员 id，不按群挡的话就扣到那个人头上。
   * 没有 ownerId 的（代建的球友、注销了的）不记。
   */
  const { data: players, error: e2 } = await admin
    .from('records')
    .select('id, data')
    .eq('kind', 'player')
    .eq('club_id', clubId)
    .in('id', impacts.map((i) => i.playerId))
  if (e2) throw new Error(`读球员失败：${e2.message}`)
  const owner = new Map<string, string>()
  for (const p of (players ?? []) as { id: string; data: { ownerId?: string | null } }[]) {
    if (typeof p.data?.ownerId === 'string' && p.data.ownerId) owner.set(p.id, p.data.ownerId)
  }

  /*
   * ownerId 群里谁都写得动：注销了的账号、乱码都可能在那里。账本的 uid 有外键，
   * 一个坏的混进去整批都写不进 —— 同一场的人全拿不到钱。挑出来、留一条、跳过。
   */
  const known = await knownUsers(admin, [...owner.values()])
  for (const [pid, uid] of owner) {
    if (known.has(uid.toLowerCase())) continue
    owner.delete(pid)
    await logError(
      admin,
      caller,
      'wallet-settle',
      `wallet-settle:owner:${pid}`,
      `wallet-settle: 球员 ${pid} 的 ownerId 不是一个存在的账号（${uid.slice(0, 40)}），${row.id} 这一场跳过它`,
    )
  }

  const opening = await openingState(admin, [...owner.keys()], row.id, row.data.endedAt ?? 0)

  const rows: Entry[] = []
  for (const i of impacts) {
    const uid = owner.get(i.playerId)
    if (uid && opening.get(i.playerId) === 'open') {
      rows.push({ uid, amount: i.coins, ref: refOf(i.playerId) })
    }
  }
  return post(admin, rows, { matchId: row.id })
}

Deno.serve(async (req) => {
  /* 预检要在验身份之前回 —— 它本来就不带 Authorization */
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const uid = await callerUid(admin, req)
    if (!uid) return json({ error: '没带登录令牌，或认不出是谁' }, 401)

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
     * 被换下去的人当初记的那一笔，按现在的 teamA / teamB 拼 ref 就再也找不到。
     * 每一笔 rally_match 都是这个函数写的，note 里一定有 matchId。
     */
    const { data: had, error: hErr } = await admin
      .from('wallet_entries')
      .select('uid, amount, ref, source')
      .eq('source', SOURCE)
      .filter('note->>matchId', 'eq', matchId)
    if (hErr) throw new Error(`读账本失败：${hErr.message}`)
    const bases = groupLedger((had ?? []) as Ledger[])

    /* 现在这一次打完是哪一次；作废、删了、重开着（没有 endedAt）就没有 */
    const ended = row.data?.endedAt
    const gen =
      !row.deleted && !voided(row.data) && row.data?.status === 'done' && typeof ended === 'number'
        ? String(ended)
        : null

    /*
     * 冲账和恢复只看账本里有没有那一笔，不看 start_at：
     * 开张之前的场次本来就没有那一笔，所以这里不会碰到它们。
     */
    const rows: Entry[] = []
    for (const b of bases.values()) {
      const r = reconcile(b, b.gen === gen)
      if (r) rows.push(r)
    }
    const note = { matchId }
    const entries = await post(admin, rows, note)

    /* 记新账才要看这一场是不是开张之后打完的 */
    if (gen !== null && (ended as number) >= start) {
      entries.push(...(await settleLive(admin, row, gen, bases, uid)))
    }

    console.log('结算:', matchId, gen === null ? '（不在账上）' : '', JSON.stringify(entries))
    return json({ entries }, 200)
  } catch (e) {
    /* 详细的原因只进日志，不回给手机（同 wallet-buy） */
    console.error('结算炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
