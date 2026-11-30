/* ------------------------------------------------------------------ *
 * 认领一个球员之后：把它原来的金币记进新主人的钱包
 *
 * 部署在 Supabase Edge Functions（Deno）。App 在一个球员被写上 ownerId
 * （建自己、或者换设备后给「先建角色后登录」的那个盖章）并推上云端之后调：
 * POST { playerId }，带调用者自己的登录令牌。
 * 返回 { entries: [{ uid, amount, ref }] } —— 只有这一次真写进去的行。
 *
 * -------------------------------------------------------------------
 * 为什么要有这一笔
 *
 * 上线脚本（scripts/wallet-opening.ts）只给开张那一刻**有主**的球员记了
 * 开户余额。没主的球员打的场次，wallet-settle 也不记（没有账号可记）。
 * 等它后来有了主，这些金币就两边都没算 —— 由这里补：
 *
 *   金额 = balanceOf(角色, 这个球员所在的群到现在为止的全部场次重放出来的金币)
 *   写法 = 和上线脚本同一笔：opening_balance / opening:<playerId>，
 *          note.upTo = 现在，note.matchIds = 这一次真算进去的那几场。
 *          wallet-settle 只挡 matchIds 里的 —— 认领之后才推上来的场次照常记
 *
 * ref 一个球员只有一个，所以这是**一次性**的：同一个人再调、换了主人
 * 再调、上线脚本已经写过的，都什么都不写。0 也照写一行占住 ref ——
 * 不然换个主人再来认领，开张后 settle 已经记过的场次会被再算一遍。
 *
 * 门：你是谁（令牌）、你是不是这个球员**现在**的主人（ownerId）。
 * 不信请求体里的任何数字，数全是回数据库重放出来的。
 *
 * 钱包没开张（start_at 是 null）就什么都不写：开张那一刻上线脚本会算它。
 * ------------------------------------------------------------------ */

import {
  countedMatchIds,
  OPENING_SOURCE,
  openingBalances,
  openingRef,
} from '../_shared/opening.ts'
import {
  callerUid,
  clubMatches,
  CORS,
  describe,
  getAdmin,
  json,
  startAt,
} from '../_shared/admin.ts'

type Entry = { uid: string; amount: number; ref: string }
type PlayerRow = { id: string; club_id: string | null; data: { ownerId?: string | null } | null }

Deno.serve(async (req) => {
  /* 预检要在验身份之前回 —— 它本来就不带 Authorization */
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const uid = await callerUid(admin, req)
    if (!uid) return json({ error: '没带登录令牌，或认不出是谁' }, 401)

    const body = await req.json().catch(() => ({}))
    const playerId = body?.playerId
    if (typeof playerId !== 'string' || !playerId) return json({ error: '没给 playerId' }, 400)

    const { data: found, error: pErr } = await admin
      .from('records')
      .select('id, club_id, data')
      .eq('kind', 'player')
      .eq('id', playerId)
      .eq('deleted', false)
      .maybeSingle()
    if (pErr) throw new Error(`读球员失败：${pErr.message}`)
    const player = found as PlayerRow | null
    if (!player) return json({ error: '没有这个球员' }, 404)
    if (player.data?.ownerId !== uid) return json({ error: '不是你的球员' }, 403)

    if ((await startAt(admin)) === null) return json({ entries: [] }, 200)

    /* 已经有这一笔（上线脚本写过，或者认领过）：不用重放了 */
    const { data: had, error: hErr } = await admin
      .from('wallet_entries')
      .select('ref')
      .eq('source', OPENING_SOURCE)
      .eq('ref', openingRef(playerId))
      .maybeSingle()
    if (hErr) throw new Error(`读账本失败：${hErr.message}`)
    if (had) return json({ entries: [] }, 200)

    const upTo = Date.now()
    const matches = player.club_id ? await clubMatches(admin, player.club_id) : []
    /* 角色和球员在同一个群；别的群里同 id 的「角色」不算（那是别人编的） */
    const { data: av, error: aErr } = player.club_id
      ? await admin
          .from('records')
          .select('data')
          .eq('kind', 'avatar')
          .eq('id', playerId)
          .eq('club_id', player.club_id)
          .eq('deleted', false)
          .maybeSingle()
      : { data: null, error: null }
    if (aErr) throw new Error(`读角色失败：${aErr.message}`)
    const avatar = (av as { data?: { spent?: number } } | null)?.data

    const amount =
      openingBalances(
        [{ id: playerId, ownerId: uid }],
        new Map([[player.club_id ?? '', matches]]),
        new Map(avatar ? [[playerId, avatar]] : []),
        upTo,
      ).get(uid)?.amount ?? 0

    /* 撞上同一个 ref（两台手机同时认领）就什么都不做 */
    const { data, error } = await admin
      .from('wallet_entries')
      .upsert(
        [
          {
            uid,
            amount,
            source: OPENING_SOURCE,
            ref: openingRef(playerId),
            note: { playerId, upTo, matchIds: countedMatchIds(matches, playerId, upTo) },
          },
        ],
        { onConflict: 'source,ref', ignoreDuplicates: true },
      )
      .select('uid, amount, ref')
    if (error) throw new Error(`记账失败：${error.message}`)
    const entries = ((data ?? []) as Entry[]).map((r) => ({ uid: r.uid, amount: r.amount, ref: r.ref }))

    console.log('认领:', playerId, JSON.stringify(entries))
    return json({ entries }, 200)
  } catch (e) {
    /* 详细的原因只进日志，不回给手机（同 wallet-buy） */
    console.error('wallet-claim 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
