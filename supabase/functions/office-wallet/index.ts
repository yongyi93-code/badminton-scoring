/* ------------------------------------------------------------------ *
 * 办公室的钱包：看余额和商店、买东西、存摆设
 *
 * 部署在 Supabase Edge Functions（Deno）。办公室带 x-office-key 调：
 *
 *   GET                 → { balance, catalog: {itemId, price}[], owned: string[], layout }
 *                         catalog 是 app = 'office' 且上架的；owned 是买过的办公室东西
 *                         （下架了也还是你的）
 *   POST { buy: itemId }  → 和 wallet-buy 同样的码（_shared/buy.ts，playerId 是空）
 *   POST { layout: [...] } → 200 | 400 { error: 'not-owned', itemId } | 400 格式不对
 *   401                     钥匙不对
 *
 * 摆设里每一样都得是自己买过的（owned_items，办公室的东西）；格式见
 * _shared/office.ts 的 parseLayout。有一样不对整份都不存。
 *
 * -------------------------------------------------------------------
 * 部署：supabase functions deploy office-wallet --no-verify-jwt
 *
 * 办公室只带 x-office-key，没有用户的登录令牌。Supabase 网关默认的
 * 「Verify JWT」开着的话，请求在进这个函数之前就被拒了（401）。所以
 * 这个函数关掉网关那一道，自己用 x-office-key 验身份（officeOf）。
 * 办公室要是另外带了 apikey / Authorization: Bearer <anon key>（有的客户端
 * 库默认会带）也没关系：这里**不看** Authorization，不把它当成用户令牌。
 * ------------------------------------------------------------------ */

import { buyFor } from '../_shared/buy.ts'
import { balanceOf, CORS, describe, getAdmin, json, officeOf, type Admin } from '../_shared/admin.ts'
import { parseLayout } from '../_shared/office.ts'

type CatalogRow = { item_id: string; price: number; active: boolean }

/** 办公室的全部商品（上架的、下架的都要：下架了买过的人照样拥有） */
async function officeCatalog(admin: Admin): Promise<CatalogRow[]> {
  const { data, error } = await admin
    .from('shop_catalog')
    .select('item_id, price, active')
    .eq('app', 'office')
    .order('item_id')
  if (error) throw new Error(`读商品表失败：${error.message}`)
  return (data ?? []) as CatalogRow[]
}

/** 这个人买过的办公室东西 */
async function ownedOffice(admin: Admin, uid: string, catalog: CatalogRow[]): Promise<string[]> {
  const { data, error } = await admin.from('owned_items').select('item_id, player_id').eq('uid', uid)
  if (error) throw new Error(`读已买清单失败：${error.message}`)
  const office = new Set(catalog.map((c) => c.item_id))
  return ((data ?? []) as { item_id: string; player_id: string | null }[])
    .filter((r) => r.player_id === null && office.has(r.item_id))
    .map((r) => r.item_id)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const office = await officeOf(admin, req)
    if (!office) return json({ error: '办公室钥匙不对' }, 401)
    const { uid } = office

    if (req.method === 'GET') {
      const catalog = await officeCatalog(admin)
      const { data: lay, error: lErr } = await admin
        .from('office_layouts')
        .select('layout')
        .eq('uid', uid)
        .maybeSingle()
      if (lErr) throw new Error(`读摆设失败：${lErr.message}`)
      const layout = (lay as { layout?: unknown } | null)?.layout
      return json(
        {
          balance: await balanceOf(admin, uid),
          catalog: catalog.filter((c) => c.active).map((c) => ({ itemId: c.item_id, price: c.price })),
          owned: await ownedOffice(admin, uid, catalog),
          layout: Array.isArray(layout) ? layout : [],
        },
        200,
      )
    }

    if (req.method !== 'POST') return json({ error: '只认 GET / POST' }, 405)
    const raw = await req.json().catch(() => ({}))
    /* 数字、字符串、数组、null 都不是我们要的：400，不是 500（'layout' in 42 会抛） */
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return json({ error: '要给 buy 或 layout' }, 400)
    }
    const body = raw as Record<string, unknown>

    if (typeof body.buy === 'string' && body.buy) return await buyFor(uid, body.buy, null)

    if ('layout' in body) {
      const layout = parseLayout(body.layout)
      if (!layout) return json({ error: 'bad-layout' }, 400)
      const owned = new Set(await ownedOffice(admin, uid, await officeCatalog(admin)))
      const missing = layout.find((e) => !owned.has(e.itemId))
      if (missing) return json({ error: 'not-owned', itemId: missing.itemId }, 400)

      const { error } = await admin
        .from('office_layouts')
        .upsert({ uid, layout, updated_at: new Date().toISOString() }, { onConflict: 'uid' })
      if (error) throw new Error(`存摆设失败：${error.message}`)
      return json({ ok: true }, 200)
    }

    return json({ error: '要给 buy 或 layout' }, 400)
  } catch (e) {
    console.error('office-wallet 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
