/* ------------------------------------------------------------------ *
 * 办公室注册：给这个账号发一把办公室钥匙
 *
 * 部署在 Supabase Edge Functions（Deno）。办公室（客户电脑上的那个
 * Node app）在设置页登录 RALLY 账号之后调它：POST，带主人自己的登录令牌。
 *
 *   200 { officeId, key }        key 只在这一次回出去，库里只存 sha256(key)
 *   409 { error: 'has-office' }  这个账号已经有一间了（钥匙丢了不在这里补发）
 *   401                          没带令牌，或认不出是谁
 *
 * 之后办公室调 office-earn / office-wallet 只带 x-office-key，不带令牌。
 * 注册不动钱，所以钱包没开张（start_at 是 null）也照样能注册。
 * ------------------------------------------------------------------ */

import { callerUid, CORS, describe, getAdmin, json } from '../_shared/admin.ts'
import { hashKey, newKey } from '../_shared/office.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const uid = await callerUid(admin, req)
    if (!uid) return json({ error: '没带登录令牌，或认不出是谁' }, 401)

    const { data: had, error: hErr } = await admin
      .from('offices')
      .select('id')
      .eq('owner_uid', uid)
      .maybeSingle()
    if (hErr) throw new Error(`查办公室失败：${hErr.message}`)
    if (had) return json({ error: 'has-office' }, 409)

    const officeId = crypto.randomUUID()
    const key = newKey()
    const { error: iErr } = await admin
      .from('offices')
      .insert({ id: officeId, owner_uid: uid, key_hash: await hashKey(key) })
    if (iErr) {
      /* 同一个人同时点了两下：owner_uid 是 unique，后到的那一下撞上 */
      if ((iErr as { code?: string }).code === '23505') return json({ error: 'has-office' }, 409)
      throw new Error(`建办公室失败：${iErr.message}`)
    }

    console.log('办公室注册:', uid, officeId)
    return json({ officeId, key }, 200)
  } catch (e) {
    console.error('office-register 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
