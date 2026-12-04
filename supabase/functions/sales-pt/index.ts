/* ------------------------------------------------------------------ *
 * Part time 点 link 登录
 *
 * 组长在组长页开 part time（sales 的 ptCreate），系统替他开一个帐号，
 * 给他一条 link：<app>/#/pt/<token>。点开 → App 把 token 送到这里 →
 * 认得、没过期 → 回一份登录（access / refresh token），App 直接登进去。
 *
 *   POST /sales-pt   body { token }   不用登录（还没有帐号可登）
 *     → 200 { officeId, access_token, refresh_token }
 *     → 404 bad-link（认不出）/ 403 expired（到期、被停）/ 500 server
 *
 * token 库里只有哈希（sales_pt_links.token_hash）；到期看 office_members.expires_at。
 * 到期之后帐号会被停（扫的时候 ban 掉），这里先挡一道，不发新登录。
 *
 * -------------------------------------------------------------------
 * 部署：supabase functions deploy sales-pt --no-verify-jwt
 *       （还没登录的人要叫得到它；身份靠 token，不靠 JWT）
 * ------------------------------------------------------------------ */

import { CORS, describe, getAdmin, json, sessionFor } from '../_shared/admin.ts'
import { hashKey } from '../_shared/office.ts'
import { check, expiredAt, Fail } from '../_shared/salesDb.ts'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  try {
    const body = (await req.json().catch(() => null)) as { token?: unknown } | null
    const token = body?.token
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return json({ error: 'bad-link' }, 404)

    const admin = await getAdmin()
    const link = check(
      await admin.from('sales_pt_links').select('office_id, uid').eq('token_hash', await hashKey(token)).maybeSingle(),
      '读 link 失败',
    ) as { office_id: string; uid: string } | null
    if (!link) return json({ error: 'bad-link' }, 404)

    const m = check(
      await admin
        .from('office_members')
        .select('removed_at, expires_at')
        .eq('office_id', link.office_id)
        .eq('uid', link.uid)
        .maybeSingle(),
      '读成员失败',
    ) as { removed_at: string | null; expires_at: string | null } | null
    if (!m || m.removed_at || expiredAt(m, Date.now())) return json({ error: 'expired' }, 403)

    const { data: u, error } = await admin.auth.admin.getUserById(link.uid)
    const email = u?.user?.email
    if (error || !email) throw new Error(`读帐号失败：${error?.message ?? '没有 email'}`)
    const s = await sessionFor(admin, email)
    return json({ officeId: link.office_id, access_token: s.access_token, refresh_token: s.refresh_token }, 200)
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.code }, e.status)
    console.error('sales-pt 出错:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
