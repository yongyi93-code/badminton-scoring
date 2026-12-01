import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'
import { hashKey, myMonthStart } from '../supabase/functions/_shared/office'

/* ------------------------------------------------------------------ *
 * 办公室那三个 Edge Function：office-register / office-earn / office-wallet
 *
 * 和 wallet-buy 一样跑的是**真的要部署上去的那份源码**，supabase-js 换成假的。
 * 钉的是「表里真的多了 / 没多哪几行」：
 *
 *   1. 注册：一个账号只有一间办公室，第二次 409；库里只存钥匙的哈希
 *   2. 钥匙不对 401，一行都没写
 *   3. 同一件事报两次只付一次；默认不封顶（cap 是 null），老板设了数字才封，多的算 capped、不写行
 *      佣金 = 金额（RM）的 50%，金额涨了补差、降了不扣
 *   4. 马来西亚时间 31 号 23:59 和 1 号 00:01 是两个月
 *   5. 摆设里有没买过的东西：400 not-owned，布局不改
 *
 * 封顶和写行在数据库里一个函数（033 的 office_earn）一把锁里做完；
 * 这里的假身照它的规矩写。
 * ------------------------------------------------------------------ */

installDeno({
  SUPABASE_URL: 'http://fake',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
})

const REGISTER = '../../supabase/functions/office-register/index.ts'
const EARN = '../../supabase/functions/office-earn/index.ts'
const WALLET = '../../supabase/functions/office-wallet/index.ts'

type Row = Record<string, unknown>
type Entry = { uid: string; amount: number; source: string; ref: string; created_at?: string }

const entries = () => fake.db.wallet_entries as unknown as Entry[]
const balance = (uid: string) =>
  entries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)
const officeEntries = () => entries().filter((e) => e.source.startsWith('office_'))

async function send(
  fn: string,
  init: { method?: string; body?: unknown; token?: string; key?: string; anon?: boolean; raw?: string },
) {
  const h: Handler = await load(fn)
  return hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (init.token) headers.set('Authorization', `Bearer ${init.token}`)
    /* 有的客户端库默认带上 anon key（apikey + Authorization: Bearer <anon>） */
    if (init.anon) {
      headers.set('apikey', 'anon-key')
      headers.set('Authorization', 'Bearer anon-key')
    }
    if (init.key !== undefined) headers.set('x-office-key', init.key)
    const method = init.method ?? 'POST'
    const res = await h(
      new Request('http://fake/f', {
        method,
        headers,
        body: method === 'GET' ? undefined : (init.raw ?? JSON.stringify(init.body ?? {})),
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })
}

const register = (token = 'tok-alice') => send(REGISTER, { token })
const earn = (key: string, events: unknown) => send(EARN, { key, body: { events } })
const walletGet = (key: string) => send(WALLET, { method: 'GET', key })
const walletPost = (key: string, body: unknown) => send(WALLET, { key, body })

/** 注册一间办公室，拿回钥匙 */
async function keyOf(token = 'tok-alice') {
  const r = await register(token)
  expect(r.status).toBe(200)
  return r.body!.key as string
}

const fund = (uid: string, amount: number) =>
  entries().push({ uid, amount, source: 'opening_balance', ref: `opening:${uid}` })

const setCap = (v: number | null) => {
  fake.db.wallet_config.find((c) => c.key === 'office_monthly_cap')!.value = v
}
const commission = (rowId: string, amount: unknown) => ({ rowId, kind: 'commission', amount })

const sales = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ rowId: `r${from + i}`, kind: 'sale' }))

const OFFICE_SOURCES = ['office_sale', 'office_convert', 'office_commission']

beforeEach(() => {
  fake.maxRows = null
  fake.updateError = null
  fake.tokens = { 'tok-alice': 'uid-alice', 'tok-bob': 'uid-bob' }
  fake.db = {
    wallet_config: [
      { key: 'start_at', value: 1 },
      { key: 'office_sale', value: 300 },
      { key: 'office_convert', value: 1000 },
      { key: 'office_commission_pct', value: 50 },
      { key: 'office_monthly_cap', value: null },
    ],
    wallet_entries: [],
    owned_items: [],
    offices: [],
    office_layouts: [],
    errors: [],
    records: [],
    shop_catalog: [
      { item_id: 'office.plant-big', app: 'office', price: 90, min_level: 0, active: true },
      { item_id: 'office.rug', app: 'office', price: 120, min_level: 0, active: true },
      { item_id: 'office.old', app: 'office', price: 50, min_level: 0, active: false },
      { item_id: 'jersey', app: 'rally', price: 90, min_level: 0, active: true },
    ],
  }
  fake.views = {
    wallet_balances: () => {
      const sums = new Map<string, number>()
      for (const e of entries()) sums.set(e.uid, (sums.get(e.uid) ?? 0) + e.amount)
      return [...sums].map(([uid, b]) => ({ uid, balance: b }))
    },
  }
  fake.rpcs = {
    /* 和 wallet-buy 测试里同一个假身（033 的 wallet_buy） */
    wallet_buy: (a) => {
      const { p_uid, p_item, p_player, p_price, p_ref } = a as {
        p_uid: string
        p_item: string
        p_player: string | null
        p_price: number
        p_ref: string
      }
      const owned = fake.db.owned_items
      if (owned.some((o) => o.uid === p_uid && o.item_id === p_item && o.player_id === p_player)) {
        return 'owned'
      }
      if (balance(p_uid) < p_price) return 'money'
      entries().push({ uid: p_uid, amount: -p_price, source: 'spend_shop', ref: p_ref })
      owned.push({ uid: p_uid, item_id: p_item, player_id: p_player })
      return 'ok'
    },
    /*
     * office_earn 的假身：和 033 里那个 SQL 函数同一个规矩。
     * p_cap 是 null = 不封顶；有数字才数本月（created_at >= p_month_start）进了多少。
     * 一件一件看：sale / convert 记过的跳过；commission 目标 = floor(金额 × pct / 100)，
     * 减去这一行已付的（ref 以 <officeId>:<rowId>:commission: 开头），只补差、不扣。
     * 放得下就写一行，放不下算 capped（不写）。
     */
    office_earn: (a) => {
      const { p_uid, p_office, p_events, p_amounts, p_cap, p_month_start } = a as {
        p_uid: string
        p_office: string
        p_events: { rowId: string; kind: string; amount?: number }[]
        p_amounts: { sale: number; convert: number; commission_pct: number }
        p_cap: number | null
        p_month_start: string
      }
      let used = entries()
        .filter(
          (e) =>
            e.uid === p_uid &&
            OFFICE_SOURCES.includes(e.source) &&
            Date.parse(e.created_at!) >= Date.parse(p_month_start),
        )
        .reduce((s, e) => s + e.amount, 0)
      let credited = 0
      let capped = 0
      for (const ev of p_events) {
        const source = `office_${ev.kind}`
        let amt: number
        let ref: string
        if (ev.kind === 'commission') {
          if (!(p_amounts.commission_pct > 0) || !(Number(ev.amount) > 0)) continue
          const target = Math.floor((Number(ev.amount) * p_amounts.commission_pct) / 100)
          const prefix = `${p_office}:${ev.rowId}:commission:`
          const paid = entries()
            .filter((e) => e.uid === p_uid && e.source === source && e.ref.startsWith(prefix))
            .reduce((s, e) => s + e.amount, 0)
          if (target <= paid) continue
          amt = target - paid
          ref = `${prefix}${target}`
        } else {
          amt = ev.kind === 'sale' ? p_amounts.sale : p_amounts.convert
          if (!(amt > 0)) continue
          ref = `${p_office}:${ev.rowId}:${ev.kind}`
        }
        if (entries().some((e) => e.source === source && e.ref === ref)) continue
        if (p_cap !== null && used + amt > p_cap) {
          capped += amt
          continue
        }
        entries().push({ uid: p_uid, amount: amt, source, ref, created_at: new Date().toISOString() })
        used += amt
        credited += amt
      }
      return { credited, capped }
    },
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('office-register', () => {
  it('第一次：200 { officeId, key }，库里只存钥匙的 sha256', async () => {
    const r = await register()
    expect(r.status).toBe(200)
    const { officeId, key } = r.body as { officeId: string; key: string }
    expect(typeof officeId).toBe('string')
    // 32 个随机字节的 base64url：43 个字符，没有 + / =
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(fake.db.offices).toHaveLength(1)
    const row = fake.db.offices[0]
    expect(row).toMatchObject({ id: officeId, owner_uid: 'uid-alice', key_hash: await hashKey(key) })
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(fake.db)).not.toContain(key)
  })

  it('注册第二次：409 has-office，不多一行、不换钥匙', async () => {
    await register()
    const before = { ...fake.db.offices[0] }
    const r = await register()
    expect(r).toEqual({ status: 409, body: { error: 'has-office' } })
    expect(fake.db.offices).toEqual([before])
  })

  it('两个账号各一间，钥匙不一样', async () => {
    const a = await keyOf('tok-alice')
    const b = await keyOf('tok-bob')
    expect(a).not.toBe(b)
    expect(fake.db.offices).toHaveLength(2)
  })

  it('不带令牌 / 认不出：401，一行都没写', async () => {
    expect((await send(REGISTER, {})).status).toBe(401)
    expect((await register('tok-nobody')).status).toBe(401)
    expect(fake.db.offices).toEqual([])
  })
})

describe('office-earn：钥匙', () => {
  it('钥匙不对 / 没带：401，一行都没写', async () => {
    await keyOf()
    expect((await earn('wrong-key', sales(1))).status).toBe(401)
    expect((await send(EARN, { body: { events: sales(1) } })).status).toBe(401)
    expect(officeEntries()).toEqual([])
  })
})

describe('office-earn：记多少', () => {
  it('一件 sale +300，ref 是 <officeId>:<rowId>:<kind>', async () => {
    const key = await keyOf()
    const officeId = fake.db.offices[0].id
    const r = await earn(key, [{ rowId: 'r1', kind: 'sale' }])
    expect(r).toEqual({ status: 200, body: { credited: 300, capped: 0, balance: 300 } })
    expect(officeEntries()).toEqual([
      expect.objectContaining({ uid: 'uid-alice', amount: 300, source: 'office_sale', ref: `${officeId}:r1:sale` }),
    ])
  })

  it('三种 kind：sale 300、convert 1000、commission 金额的 50%', async () => {
    const key = await keyOf()
    const officeId = fake.db.offices[0].id
    const r = await earn(key, [
      { rowId: 'r1', kind: 'sale' },
      { rowId: 'r1', kind: 'convert' },
      commission('r1', 2000),
    ])
    expect(r.body).toEqual({ credited: 2300, capped: 0, balance: 2300 })
    expect(officeEntries().map((e) => [e.source, e.amount, e.ref])).toEqual([
      ['office_sale', 300, `${officeId}:r1:sale`],
      ['office_convert', 1000, `${officeId}:r1:convert`],
      ['office_commission', 1000, `${officeId}:r1:commission:1000`],
    ])
  })

  it('同一件事报两次：只付一次', async () => {
    const key = await keyOf()
    await earn(key, [{ rowId: 'r1', kind: 'sale' }])
    const r = await earn(key, [{ rowId: 'r1', kind: 'sale' }])
    expect(r.body).toEqual({ credited: 0, capped: 0, balance: 300 })
    // 同一次里报两遍也一样
    const r2 = await earn(key, [{ rowId: 'r2', kind: 'sale' }, { rowId: 'r2', kind: 'sale' }])
    expect(r2.body).toEqual({ credited: 300, capped: 0, balance: 600 })
    expect(officeEntries()).toHaveLength(2)
  })

  it('默认不封顶（cap 是 null）：12 件 sale 全记，capped 0', async () => {
    const key = await keyOf()
    const r = await earn(key, sales(12))
    expect(r).toEqual({ status: 200, body: { credited: 3600, capped: 0, balance: 3600 } })
    expect(officeEntries()).toHaveLength(12)
  })

  it('老板设了数字封顶还是管用：3000 → 11 件 sale 记 10 件、capped 300', async () => {
    setCap(3000)
    const key = await keyOf()
    const r = await earn(key, sales(11))
    expect(r).toEqual({ status: 200, body: { credited: 3000, capped: 300, balance: 3000 } })
    expect(officeEntries()).toHaveLength(10)
    const again = await earn(key, sales(11))
    expect(again.body).toEqual({ credited: 0, capped: 300, balance: 3000 })
    expect(officeEntries()).toHaveLength(10)
  })

  it('封顶设成 0：什么都放不下（0 是数字，不是没有）', async () => {
    setCap(0)
    const key = await keyOf()
    expect((await earn(key, sales(1))).body).toEqual({ credited: 0, capped: 300, balance: 0 })
  })

  it('wallet_config 的封顶不是 null 也不是非负整数：500，不写行', async () => {
    const key = await keyOf()
    setCap(-5)
    expect((await earn(key, sales(1))).status).toBe(500)
    setCap(1.5)
    expect((await earn(key, sales(1))).status).toBe(500)
    expect(officeEntries()).toEqual([])
  })

  it('佣金：20000 → 10000 币；同一笔再报 → 0', async () => {
    const key = await keyOf()
    const r = await earn(key, [commission('r1', 20000)])
    expect(r.body).toEqual({ credited: 10000, capped: 0, balance: 10000 })
    const again = await earn(key, [commission('r1', 20000)])
    expect(again.body).toEqual({ credited: 0, capped: 0, balance: 10000 })
    expect(officeEntries()).toHaveLength(1)
  })

  it('佣金分期涨：20000 → 30000 只补 5000；金额降了不扣', async () => {
    const key = await keyOf()
    const officeId = fake.db.offices[0].id
    await earn(key, [commission('r1', 20000)])
    const up = await earn(key, [commission('r1', 30000)])
    expect(up.body).toEqual({ credited: 5000, capped: 0, balance: 15000 })
    expect(officeEntries().map((e) => e.ref)).toEqual([
      `${officeId}:r1:commission:10000`,
      `${officeId}:r1:commission:15000`,
    ])
    const down = await earn(key, [commission('r1', 10000)])
    expect(down.body).toEqual({ credited: 0, capped: 0, balance: 15000 })
    // 涨回已付过的数也不会再付
    expect((await earn(key, [commission('r1', 30000)])).body).toMatchObject({ credited: 0 })
    expect(officeEntries()).toHaveLength(2)
  })

  it('佣金同一次里报两遍 / 不同行互不影响；rowId 带 % _ 不会串到别的行', async () => {
    const key = await keyOf()
    const r = await earn(key, [commission('a%', 2000), commission('a%', 2000), commission('a_b', 2000), commission('axb', 2000)])
    expect(r.body).toMatchObject({ credited: 3000 })
    expect(officeEntries()).toHaveLength(3)
  })

  it('佣金向下取整：333 → 166', async () => {
    const key = await keyOf()
    expect((await earn(key, [commission('r1', 333)])).body).toMatchObject({ credited: 166, balance: 166 })
  })

  it('佣金金额没有 / 0 / 负数 / NaN / 字符串 / 超过 1,000,000：丢掉，不记也不报错', async () => {
    const key = await keyOf()
    const r = await earn(key, [
      { rowId: 'r1', kind: 'commission' },
      commission('r2', 0),
      commission('r3', -100),
      commission('r4', Number.NaN),
      commission('r5', '2000'),
      commission('r6', 1_000_001),
      commission('r7', null),
      commission('r8', 1_000_000),
    ])
    expect(r.body).toEqual({ credited: 500_000, capped: 0, balance: 500_000 })
    expect(officeEntries()).toHaveLength(1)
  })

  it('sale / convert 带 amount 也不管它', async () => {
    const key = await keyOf()
    const r = await earn(key, [
      { rowId: 'r1', kind: 'sale', amount: 99999 },
      { rowId: 'r1', kind: 'convert', amount: 5 },
    ])
    expect(r.body).toMatchObject({ credited: 1300 })
  })

  it('封顶对佣金差额也算：cap 12000，已付 10000 的佣金涨到 30000 → 差 5000 放不下，capped 5000、不写行', async () => {
    const key = await keyOf()
    await earn(key, [commission('r1', 20000)])
    setCap(12000)
    const r = await earn(key, [commission('r1', 30000)])
    expect(r.body).toEqual({ credited: 0, capped: 5000, balance: 10000 })
    expect(officeEntries()).toHaveLength(1)
  })

  it('封顶只算办公室的进账：开户余额和花掉的不占额度', async () => {
    setCap(3000)
    const key = await keyOf()
    fund('uid-alice', 5000)
    const r = await earn(key, sales(10))
    expect(r.body).toEqual({ credited: 3000, capped: 0, balance: 8000 })
  })

  it('认不出的 kind、空 rowId、太长的 rowId：不算、不记，也不报错', async () => {
    const key = await keyOf()
    const r = await earn(key, [
      { rowId: 'r1', kind: 'bonus' },
      { rowId: '', kind: 'sale' },
      { rowId: 'x'.repeat(65), kind: 'sale' },
      { rowId: 7, kind: 'sale' },
      null,
      { rowId: 'x'.repeat(64), kind: 'sale' },
    ])
    expect(r.body).toEqual({ credited: 300, capped: 0, balance: 300 })
    expect(officeEntries()).toHaveLength(1)
  })

  it('一次多过 200 件：400，一行都没写', async () => {
    const key = await keyOf()
    expect((await earn(key, sales(201))).status).toBe(400)
    expect((await earn(key, 'nope')).status).toBe(400)
    expect(officeEntries()).toEqual([])
    expect((await earn(key, sales(200))).status).toBe(200)
  })

  it('钱包还没开张（start_at 是 null）：什么都不写，credited 0', async () => {
    const key = await keyOf()
    fake.db.wallet_config.find((c) => c.key === 'start_at')!.value = null
    fund('uid-alice', 40)
    const r = await earn(key, sales(2))
    expect(r).toEqual({ status: 200, body: { credited: 0, capped: 0, balance: 40 } })
    expect(officeEntries()).toEqual([])
  })
})

describe('office-earn：马来西亚的月份', () => {
  it('myMonthStart：31 号 23:59 MYT 和 1 号 00:01 MYT 是两个月', () => {
    expect(myMonthStart(Date.parse('2026-10-31T23:59:00+08:00'))).toBe('2026-09-30T16:00:00.000Z')
    expect(myMonthStart(Date.parse('2026-11-01T00:01:00+08:00'))).toBe('2026-10-31T16:00:00.000Z')
    // UTC 还是 11 月 30 号、马来西亚已经是 12 月 1 号：算 12 月
    expect(myMonthStart(Date.parse('2026-11-30T20:00:00Z'))).toBe('2026-11-30T16:00:00.000Z')
    expect(myMonthStart(Date.parse('2026-12-31T15:59:59Z'))).toBe('2026-11-30T16:00:00.000Z')
    expect(myMonthStart(Date.parse('2026-12-31T16:00:00Z'))).toBe('2026-12-31T16:00:00.000Z')
  })

  it('封顶设了数字时：31 号 23:59 封顶了，1 号 00:01 又能进账', async () => {
    setCap(3000)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-31T23:59:00+08:00'))
    const key = await keyOf()
    expect((await earn(key, sales(10))).body).toMatchObject({ credited: 3000, capped: 0 })
    expect((await earn(key, sales(1, 11))).body).toMatchObject({ credited: 0, capped: 300 })

    vi.setSystemTime(new Date('2026-11-01T00:01:00+08:00'))
    const r = await earn(key, sales(1, 11))
    expect(r.body).toEqual({ credited: 300, capped: 0, balance: 3300 })
    expect(officeEntries()).toHaveLength(11)
  })
})

describe('office-wallet', () => {
  it('钥匙不对：GET 和 POST 都 401', async () => {
    await keyOf()
    expect((await walletGet('nope')).status).toBe(401)
    expect((await walletPost('nope', { buy: 'office.rug' })).status).toBe(401)
  })

  it('GET：余额、上架的办公室商品、买过的、布局', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    const r = await walletGet(key)
    expect(r).toEqual({
      status: 200,
      body: {
        balance: 500,
        catalog: [
          { itemId: 'office.plant-big', price: 90 },
          { itemId: 'office.rug', price: 120 },
        ],
        owned: [],
        layout: [],
      },
    })
  })

  it('POST buy：从钱包扣，owned_items 记一行（player_id 空）', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    const r = await walletPost(key, { buy: 'office.rug' })
    expect(r).toEqual({ status: 200, body: { balance: 380 } })
    expect(fake.db.owned_items).toEqual([{ uid: 'uid-alice', item_id: 'office.rug', player_id: null }])
    expect((await walletGet(key)).body).toMatchObject({ balance: 380, owned: ['office.rug'] })
    // 和 wallet-buy 同样的码：再买 409，钱不够 402
    expect((await walletPost(key, { buy: 'office.rug' })).status).toBe(409)
    expect((await walletPost(key, { buy: 'office.old' })).status).toBe(404)
  })

  it('POST buy 钱不够：402，一行都没写', async () => {
    const key = await keyOf()
    fund('uid-alice', 10)
    expect(await walletPost(key, { buy: 'office.rug' })).toEqual({ status: 402, body: { error: 'money' } })
    expect(fake.db.owned_items).toEqual([])
    expect(balance('uid-alice')).toBe(10)
  })

  it('POST buy RALLY 的东西：403，一行都没写', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    expect((await walletPost(key, { buy: 'jersey' })).status).toBe(403)
    expect(fake.db.owned_items).toEqual([])
  })

  const spot = (itemId: string, extra: Row = {}) => ({ itemId, x: 1.5, z: -2, floor: 0, rot: 90, ...extra })

  it('POST layout：买过的东西摆好，GET 读回来', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    await walletPost(key, { buy: 'office.rug' })
    const layout = [spot('office.rug'), spot('office.rug', { floor: 1, x: 0 })]
    expect((await walletPost(key, { layout })).status).toBe(200)
    expect((await walletGet(key)).body!.layout).toEqual(layout)
    // 再摆一次是替换，不是多一行
    expect((await walletPost(key, { layout: [spot('office.rug')] })).status).toBe(200)
    expect(fake.db.office_layouts).toHaveLength(1)
    expect((await walletGet(key)).body!.layout).toEqual([spot('office.rug')])
  })

  it('POST layout 里有没买过的：400 not-owned，布局不变', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    await walletPost(key, { buy: 'office.rug' })
    await walletPost(key, { layout: [spot('office.rug')] })
    const r = await walletPost(key, { layout: [spot('office.rug'), spot('office.plant-big')] })
    expect(r).toEqual({ status: 400, body: { error: 'not-owned', itemId: 'office.plant-big' } })
    expect((await walletGet(key)).body!.layout).toEqual([spot('office.rug')])
  })

  it('POST layout 别人买的也不算自己的', async () => {
    const key = await keyOf()
    fake.db.owned_items.push({ uid: 'uid-bob', item_id: 'office.rug', player_id: null })
    expect((await walletPost(key, { layout: [spot('office.rug')] })).body).toEqual({
      error: 'not-owned',
      itemId: 'office.rug',
    })
    expect(fake.db.office_layouts).toEqual([])
  })

  it('POST layout 格式不对：400，布局不变', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    await walletPost(key, { buy: 'office.rug' })
    for (const bad of [
      'nope',
      [spot('office.rug', { x: Number.NaN })],
      [spot('office.rug', { rot: '90' })],
      [spot('office.rug', { floor: 2 })],
      [spot('office.rug', { itemId: 5 })],
      [null],
      Array.from({ length: 201 }, () => spot('office.rug')),
    ]) {
      expect((await walletPost(key, { layout: bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400)
    }
    expect(fake.db.office_layouts).toEqual([])
  })

  it('POST 什么都没给：400', async () => {
    const key = await keyOf()
    expect((await walletPost(key, {})).status).toBe(400)
  })
})

/*
 * 这两个函数部署时关掉网关的 Verify JWT（--no-verify-jwt），自己看 x-office-key。
 * 有的客户端库默认还带 apikey / Authorization: Bearer <anon key> —— 那不是
 * 用户令牌，函数不能因此拒绝，也不能把它当成谁。
 */
describe('办公室函数：只看 x-office-key', () => {
  it('另外带了 anon key（apikey + Authorization）：照常认钥匙', async () => {
    const key = await keyOf()
    fund('uid-alice', 500)
    const e = await send(EARN, { key, anon: true, body: { events: sales(1) } })
    expect(e.status).toBe(200)
    expect(e.body).toMatchObject({ credited: 300 })
    const g = await send(WALLET, { method: 'GET', key, anon: true })
    expect(g.status).toBe(200)
    expect(g.body).toMatchObject({ balance: 800 })
  })

  it('只带用户令牌、不带 x-office-key：401（令牌不能顶替钥匙）', async () => {
    await keyOf()
    expect((await send(EARN, { token: 'tok-alice', body: { events: sales(1) } })).status).toBe(401)
    expect((await send(WALLET, { method: 'GET', token: 'tok-alice' })).status).toBe(401)
  })

  it('office-wallet POST 的请求体不是对象（数字、数组、null）：400，不是 500', async () => {
    const key = await keyOf()
    for (const raw of ['42', '[1,2]', 'null', '"layout"']) {
      const r = await send(WALLET, { key, raw })
      expect(r.status, raw).toBe(400)
    }
  })

  it('两个函数的文件头写明了 --no-verify-jwt', async () => {
    const { readFileSync } = await import('node:fs')
    for (const f of ['office-earn', 'office-wallet']) {
      const src = readFileSync(`supabase/functions/${f}/index.ts`, 'utf8')
      expect(src, f).toContain(`supabase functions deploy ${f} --no-verify-jwt`)
    }
  })
})

describe('035-catalog-office.sql', () => {
  const file = readFileSync('supabase/035-catalog-office.sql', 'utf8')
  const ITEMS: [string, number][] = [
    ['office.plant-small', 20],
    ['office.plant-big', 200],
    ['office.rug', 500],
    ['office.beanbag', 1500],
    ['office.neon', 3000],
    ['office.vending', 8000],
    ['office.trophy', 15000],
    ['office.aquarium', 50000],
    ['office.piano', 150000],
    ['office.sports-car', 400000],
    ['office.gold-statue', 1000000],
    ['office.pet.local-dog', 3000],
    ['office.pet.pom', 6000],
    ['office.set.kitchen', 5000],
    ['office.set.reading', 10000],
    ['office.set.lounge', 20000],
    ['office.set.games', 30000],
    ['office.set.gym', 40000],
    ['office.set.snooker', 60000],
    ['office.set.ktv', 80000],
    ['office.set.court', 200000],
    ['office.set.terrace', 300000],
  ]

  it('二十二件办公室商品，价钱照抄', () => {
    for (const [id, price] of ITEMS) {
      expect(file, id).toContain(`('${id}', 'office', ${price}, 0, true)`)
    }
    expect(file.match(/\('office\./g)).toHaveLength(ITEMS.length)
  })

  it('能重复跑、从不删；开头说价钱是老板定的', () => {
    expect(file).toMatch(
      /on conflict \(item_id\) do update set\s+app = excluded\.app,\s+price = excluded\.price,\s+min_level = excluded\.min_level,\s+active = excluded\.active/,
    )
    expect(file).not.toMatch(/delete from/i)
    expect(file.slice(0, 1200)).toMatch(/老板定|owner/i)
  })
})
