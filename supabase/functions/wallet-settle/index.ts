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
 *   球员的开户余额已经算过这一场      后来才认领的（wallet-claim），见 coveredByOpening
 * ------------------------------------------------------------------ */

import { replayMatches, voided, type Match } from '../_shared/coins.ts'
import { OPENING_SOURCE, openingRef } from '../_shared/opening.ts'
import {
  callerUid,
  clubMatches,
  describe,
  getAdmin,
  json,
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

/**
 * 哪几个球员的这一场已经算进开户余额了。
 *
 * 开户那一笔（opening:<playerId>，见 _shared/opening.ts）：
 *   · wallet-claim 写的带 note.matchIds —— 只认这几场。认领那一刻还没推上来的
 *     场次（别人的手机晚同步、手机时钟比服务器慢）endedAt 可能早于 upTo，
 *     但认领没看见它，得照常记，按 upTo 挡就永远丢了
 *   · 上线脚本写的没有 matchIds，按 note.upTo：那之前打完的都在里面
 *     （它的 upTo 就是 start_at，本来就挡在外面）
 * 不挡的话，认领之后登录补结（startWallet）会把认领算过的场次再记一次。
 */
async function coveredByOpening(
  admin: Admin,
  playerIds: string[],
  matchId: string,
  endedAt: number,
): Promise<Set<string>> {
  if (playerIds.length === 0) return new Set()
  const { data, error } = await admin
    .from('wallet_entries')
    .select('ref, note')
    .eq('source', OPENING_SOURCE)
    .in('ref', playerIds.map(openingRef))
  if (error) throw new Error(`读开户余额失败：${error.message}`)
  const out = new Set<string>()
  type Note = { playerId?: unknown; upTo?: unknown; matchIds?: unknown }
  for (const e of (data ?? []) as { note?: Note | null }[]) {
    const { playerId, upTo, matchIds } = e.note ?? {}
    if (typeof playerId !== 'string') continue
    const hit = Array.isArray(matchIds)
      ? matchIds.includes(matchId)
      : typeof upTo === 'number' && endedAt < upTo
    if (hit) out.add(playerId)
  }
  return out
}

/* ------------------------------------------------------------------ *
 * 这一场还算数的时候：照重放记账
 * ------------------------------------------------------------------ */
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

  const covered = await coveredByOpening(admin, [...owner.keys()], row.id, row.data.endedAt ?? 0)

  const rows: Entry[] = []
  for (const i of impacts) {
    const uid = owner.get(i.playerId)
    if (uid && !covered.has(i.playerId)) {
      rows.push({ uid, amount: i.coins, ref: `${row.id}:${i.playerId}` })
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
      /* 「恢复之后又作废」v1 不处理：写一条 errors，指纹按 matchId 定 */
      await logError(
        admin,
        uid,
        'wallet-settle',
        `wallet-settle:revoid:${matchId}`,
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
