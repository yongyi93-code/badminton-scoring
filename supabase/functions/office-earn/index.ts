/* ------------------------------------------------------------------ *
 * 办公室进账：成交、转贷款、收到佣金 → 钱包里的金币
 *
 * 部署在 Supabase Edge Functions（Deno）。办公室每跑完一轮，把 Sales
 * Report 里**全部**核对过的行报上来（不只是新的）：
 *
 *   POST  header x-office-key
 *   body  { events: { rowId, kind: 'sale' | 'convert' | 'commission' }[] }   最多 200 件
 *   →     200 { credited, capped, balance }  |  401 钥匙不对  |  400 不是数组 / 太多
 *
 * 每一件一行账：source = office_<kind>，ref = <officeId>:<rowId>:<kind>。
 * 金额按 wallet_config 的 office_<kind>。ref 撞 unique，同一件报几次都只付一次。
 *
 * -------------------------------------------------------------------
 * 每月封顶（wallet_config.office_monthly_cap）
 *
 * 这个人本月（马来西亚时间的月份）办公室进账加起来不过封顶。放不下的
 * 算 capped，**不写行** —— 办公室每次都报全部的行，下个月它再报上来，
 * 那时候就能付。数本月进了多少、再写，在 033 的 office_earn 里一把锁
 * 做完（和花钱同一把），办公室同时报两次也不会一起付过封顶。
 *
 * 钱包没开张（start_at 是 null）：什么都不写，credited 0。
 *
 * -------------------------------------------------------------------
 * 部署：supabase functions deploy office-earn --no-verify-jwt
 *
 * 办公室只带 x-office-key，没有用户的登录令牌。Supabase 网关默认的
 * 「Verify JWT」开着的话，请求在进这个函数之前就被拒了（401）。所以
 * 这个函数关掉网关那一道，自己用 x-office-key 验身份（officeOf）。
 * 办公室要是另外带了 apikey / Authorization: Bearer <anon key>（有的客户端
 * 库默认会带）也没关系：这里**不看** Authorization，不把它当成用户令牌。
 * ------------------------------------------------------------------ */

import { balanceOf, CORS, describe, getAdmin, json, officeOf, startAt, type Admin } from '../_shared/admin.ts'
import { myMonthStart, OFFICE_KINDS, parseEvents } from '../_shared/office.ts'

/** wallet_config 里的一个数。没有、或不是正整数 → 报错（宁可不付，也不按 0 / 乱数付） */
async function configInts(admin: Admin, keys: string[]): Promise<Record<string, number>> {
  const { data, error } = await admin.from('wallet_config').select('key, value').in('key', keys)
  if (error) throw new Error(`读 wallet_config 失败：${error.message}`)
  const out: Record<string, number> = {}
  for (const r of (data ?? []) as { key: string; value: unknown }[]) out[r.key] = Number(r.value)
  for (const k of keys) {
    if (!Number.isInteger(out[k]) || out[k] < 0) throw new Error(`wallet_config.${k} 不对：${out[k]}`)
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const admin = await getAdmin()
    const office = await officeOf(admin, req)
    if (!office) return json({ error: '办公室钥匙不对' }, 401)

    const body = await req.json().catch(() => ({}))
    const events = parseEvents(body?.events)
    if (!events) return json({ error: `events 要是数组，最多 200 件` }, 400)

    if ((await startAt(admin)) === null) {
      return json({ credited: 0, capped: 0, balance: await balanceOf(admin, office.uid) }, 200)
    }

    const cfg = await configInts(admin, [
      ...OFFICE_KINDS.map((k) => `office_${k}`),
      'office_monthly_cap',
    ])
    const amounts = Object.fromEntries(OFFICE_KINDS.map((k) => [k, cfg[`office_${k}`]]))

    let credited = 0
    let capped = 0
    if (events.length > 0) {
      const { data, error } = await admin.rpc('office_earn', {
        p_uid: office.uid,
        p_office: office.officeId,
        p_events: events,
        p_amounts: amounts,
        p_cap: cfg.office_monthly_cap,
        p_month_start: myMonthStart(Date.now()),
      })
      if (error) throw new Error(`office_earn 失败：${error.message}`)
      const res = data as { credited?: unknown; capped?: unknown } | null
      credited = Number(res?.credited ?? 0)
      capped = Number(res?.capped ?? 0)
    }

    console.log('办公室进账:', office.officeId, events.length, '件', credited, capped)
    return json({ credited, capped, balance: await balanceOf(admin, office.uid) }, 200)
  } catch (e) {
    console.error('office-earn 炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
})
