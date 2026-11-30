/* ------------------------------------------------------------------ *
 * 商店买东西：从钱包里扣
 *
 * 部署在 Supabase Edge Functions（Deno）。App 的「买下」按钮调它：
 * POST { itemId, playerId }，带调用者自己的登录令牌。
 *
 * 门只有这里的一道（你是谁）；价钱、段位、球员是不是你的、钱够不够，
 * 全在 _shared/buy.ts 的 buyFor 里 —— 办公室那边的函数也用它。
 * 返回什么见那个文件开头。
 * ------------------------------------------------------------------ */

import { buyFor } from '../_shared/buy.ts'
import { callerUid, CORS, describe, getAdmin, json } from '../_shared/admin.ts'

Deno.serve(async (req) => {
  /* 预检要在验身份之前回 —— 它本来就不带 Authorization */
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const uid = await callerUid(admin, req)
    if (!uid) return json({ error: '没带登录令牌，或认不出是谁' }, 401)

    const body = await req.json().catch(() => ({}))
    const itemId = body?.itemId
    if (typeof itemId !== 'string' || !itemId) return json({ error: '没给 itemId' }, 400)
    const playerId =
      typeof body?.playerId === 'string' && body.playerId ? (body.playerId as string) : null

    return await buyFor(uid, itemId, playerId)
  } catch (e) {
    console.error('wallet-buy 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
