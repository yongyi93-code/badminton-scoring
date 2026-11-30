import { beforeEach, describe, expect, it } from 'vitest'
import { fake } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'

/* ------------------------------------------------------------------ *
 * wallet-buy：商店买东西从钱包里扣
 *
 * 和 wallet-settle 一样跑的是**真的要部署上去的那份源码**，只是
 * supabase-js 换成了假的。钉的是「账本和已买清单里真的多了 / 没多哪几行」：
 *
 *   1. 钱够：余额少了一个价钱，owned_items 多一行，角色衣柜里也有了
 *   2. 钱不够 402、已经有了 409、段位不够 403、别人的球员 403 ——
 *      而且这几种一行都没写
 *   3. 同时点两件、钱只够一件：一个 200、一个 402，只扣了一次
 *
 * 扣钱 + 记「买了」是数据库里一个函数（033 的 wallet_buy）一次做完的；
 * 这里的假身照它的规矩写：锁 → 有没有 → 钱够不够 → 两行一起写。
 * ------------------------------------------------------------------ */

installDeno({
  SUPABASE_URL: 'http://fake',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
})

const FN = '../../supabase/functions/wallet-buy/index.ts'

type Row = Record<string, unknown>
type Entry = { uid: string; amount: number; source: string; ref: string; note?: unknown }
type Owned = { uid: string; item_id: string; player_id: string | null }

const entries = () => fake.db.wallet_entries as unknown as Entry[]
const owned = () => fake.db.owned_items as unknown as Owned[]
const balance = (uid: string) =>
  entries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)
const avatar = (playerId: string) =>
  fake.db.records.find((r) => r.kind === 'avatar' && r.id === playerId) as
    | { data: { owned: string[] } }
    | undefined

const call = (h: Handler, body: unknown, token?: string) =>
  hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await h(
      new Request('http://fake/wallet-buy', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })

const buy = async (itemId: string, playerId?: string, token = 'tok-alice') =>
  call(await load(FN), playerId === undefined ? { itemId } : { itemId, playerId }, token)

const fund = (uid: string, amount: number) =>
  entries().push({ uid, amount, source: 'opening_balance', ref: `opening:${uid}` })

const MIN = 60_000
let seq = 0
/** p-a 赢 p-b 一场（21:15，打了十分钟）。每场 +10 MMR */
function win(id: string): Row {
  const at = 1_700_000_000_000 + seq * 20 * MIN
  seq++
  return {
    id,
    sessionId: `s${seq}`,
    teamA: ['p-a'],
    teamB: ['p-b'],
    games: [{ a: 21, b: 15 }],
    status: 'done',
    seq,
    startedAt: at,
    firstPointAt: at,
    lastPointAt: at + 10 * MIN,
    endedAt: at + 10 * MIN,
  }
}

beforeEach(() => {
  seq = 0
  fake.maxRows = null
  fake.updateError = null
  fake.tokens = { 'tok-alice': 'uid-alice', 'tok-bob': 'uid-bob' }
  fake.db = {
    wallet_config: [{ key: 'start_at', value: 1 }],
    wallet_entries: [],
    owned_items: [],
    errors: [],
    shop_catalog: [
      { item_id: 'jersey', app: 'rally', price: 90, min_level: 0, active: true },
      { item_id: 'racket-blue', app: 'rally', price: 90, min_level: 0, active: true },
      { item_id: 'elite', app: 'rally', price: 240, min_level: 1, active: true },
      { item_id: 'retired', app: 'rally', price: 50, min_level: 0, active: false },
      { item_id: 'desk', app: 'office', price: 100, min_level: 0, active: true },
    ],
    records: [
      { kind: 'player', id: 'p-a', club_id: 'c1', deleted: false, data: { name: '阿丽', ownerId: 'uid-alice' } },
      { kind: 'player', id: 'p-b', club_id: 'c1', deleted: false, data: { name: '阿博', ownerId: 'uid-bob' } },
      { kind: 'avatar', id: 'p-a', club_id: 'c1', deleted: false, data: { playerId: 'p-a', owned: ['tee'], spent: 0 } },
    ],
  }
  /* 余额视图：假客户端里视图不会自己跟着表变 */
  fake.views = {
    wallet_balances: () => {
      const sums = new Map<string, number>()
      for (const e of entries()) sums.set(e.uid, (sums.get(e.uid) ?? 0) + e.amount)
      return [...sums].map(([uid, b]) => ({ uid, balance: b }))
    },
  }
  /*
   * wallet_buy 的假身：和 033 里那个 SQL 函数同一个规矩。
   * JS 这一段是同步跑完的，等于那把锁 —— 两次调用不会交错。
   */
  fake.rpcs = {
    wallet_buy: (a) => {
      const { p_uid, p_item, p_player, p_price, p_ref } = a as {
        p_uid: string
        p_item: string
        p_player: string | null
        p_price: number
        p_ref: string
      }
      if (owned().some((o) => o.uid === p_uid && o.item_id === p_item && o.player_id === p_player)) {
        return 'owned'
      }
      if (balance(p_uid) < p_price) return 'money'
      entries().push({ uid: p_uid, amount: -p_price, source: 'spend_shop', ref: p_ref })
      owned().push({ uid: p_uid, item_id: p_item, player_id: p_player })
      return 'ok'
    },
  }
})

describe('wallet-buy：谁调得动', () => {
  it('预检不用带令牌', async () => {
    const res = await hush(async () =>
      (await load(FN))(new Request('http://fake/f', { method: 'OPTIONS' })),
    )
    expect(res.status).toBe(200)
  })

  it('不带令牌 401，一行都没写', async () => {
    fund('uid-alice', 500)
    const r = await call(await load(FN), { itemId: 'jersey', playerId: 'p-a' })
    expect(r.status).toBe(401)
    expect(balance('uid-alice')).toBe(500)
    expect(owned()).toEqual([])
  })

  it('别人的球员：403 not-yours，一行都没写', async () => {
    fund('uid-alice', 500)
    const r = await buy('jersey', 'p-b')
    expect(r).toEqual({ status: 403, body: { error: 'not-yours' } })
    expect(balance('uid-alice')).toBe(500)
    expect(owned()).toEqual([])
  })

  it('RALLY 的东西不给球员：403 not-yours', async () => {
    fund('uid-alice', 500)
    expect((await buy('jersey')).body).toEqual({ error: 'not-yours' })
    expect(owned()).toEqual([])
  })

  it('没有这件、或已经下架：404 item', async () => {
    fund('uid-alice', 500)
    expect(await buy('nope', 'p-a')).toEqual({ status: 404, body: { error: 'item' } })
    expect(await buy('retired', 'p-a')).toEqual({ status: 404, body: { error: 'item' } })
    expect(balance('uid-alice')).toBe(500)
    expect(owned()).toEqual([])
  })

  it('没给 itemId：400', async () => {
    expect((await call(await load(FN), {}, 'tok-alice')).status).toBe(400)
  })
})

describe('wallet-buy：买', () => {
  it('钱够：余额少一个价钱，已买清单和角色衣柜里都有了', async () => {
    fund('uid-alice', 500)
    const r = await buy('jersey', 'p-a')
    expect(r).toEqual({ status: 200, body: { balance: 410 } })
    expect(balance('uid-alice')).toBe(410)
    expect(entries()).toContainEqual(
      expect.objectContaining({ uid: 'uid-alice', amount: -90, source: 'spend_shop', ref: 'uid-alice:jersey:p-a' }),
    )
    expect(owned()).toEqual([{ uid: 'uid-alice', item_id: 'jersey', player_id: 'p-a' }])
    expect(avatar('p-a')?.data.owned).toEqual(['tee', 'jersey'])
  })

  it('钱不够：402 money，一行都没写', async () => {
    fund('uid-alice', 89)
    const r = await buy('jersey', 'p-a')
    expect(r).toEqual({ status: 402, body: { error: 'money' } })
    expect(entries()).toHaveLength(1)
    expect(owned()).toEqual([])
    expect(avatar('p-a')?.data.owned).toEqual(['tee'])
  })

  it('已经买过：409 owned，不再扣', async () => {
    fund('uid-alice', 500)
    await buy('jersey', 'p-a')
    const r = await buy('jersey', 'p-a')
    expect(r).toEqual({ status: 409, body: { error: 'owned' } })
    expect(balance('uid-alice')).toBe(410)
    expect(owned()).toHaveLength(1)
  })

  /* 钱包上线之前用本地金币买的，只记在角色衣柜里 —— 不能再收一次钱 */
  it('角色衣柜里早就有（钱包之前买的）：409 owned，不扣', async () => {
    fund('uid-alice', 500)
    avatar('p-a')!.data.owned.push('jersey')
    expect((await buy('jersey', 'p-a')).status).toBe(409)
    expect(balance('uid-alice')).toBe(500)
    expect(owned()).toEqual([])
  })

  it('段位不够：403 level，一行都没写', async () => {
    fund('uid-alice', 1000)
    const r = await buy('elite', 'p-a')
    expect(r).toEqual({ status: 403, body: { error: 'level' } })
    expect(balance('uid-alice')).toBe(1000)
    expect(owned()).toEqual([])
  })

  /* 赢五场 = 50 MMR = 卫士（第 1 段），elite 的门槛刚好够 */
  it('段位够了（按这个球员所在群的比赛重放）：买得到', async () => {
    fund('uid-alice', 1000)
    for (let i = 1; i <= 5; i++) {
      const m = win(`m${i}`)
      fake.db.records.push({ kind: 'match', id: m.id, club_id: 'c1', deleted: false, data: m })
    }
    const r = await buy('elite', 'p-a')
    expect(r).toEqual({ status: 200, body: { balance: 760 } })
  })

  it('同时买两件、钱只够一件：一个 200 一个 402，只扣了一次', async () => {
    fund('uid-alice', 100)
    const h = await load(FN)
    const [x, y] = await Promise.all([
      call(h, { itemId: 'jersey', playerId: 'p-a' }, 'tok-alice'),
      call(h, { itemId: 'racket-blue', playerId: 'p-a' }, 'tok-alice'),
    ])
    expect([x.status, y.status].sort()).toEqual([200, 402])
    expect(balance('uid-alice')).toBe(10)
    expect(owned()).toHaveLength(1)
    expect(entries().filter((e) => e.source === 'spend_shop')).toHaveLength(1)
  })

  /*
   * 钱已经扣了、东西也记进 owned_items 了，只是角色衣柜那一下没写上：
   * 照样算买到（200），只是留一条 errors 给管理员看。App 也认 owned_items。
   */
  it('写角色衣柜失败：照样 200，已买清单有，记一条 errors', async () => {
    fund('uid-alice', 500)
    fake.updateError = 'boom'
    const r = await buy('jersey', 'p-a')
    expect(r.status).toBe(200)
    expect(owned()).toHaveLength(1)
    expect(fake.db.errors).toHaveLength(1)
    expect(fake.db.errors[0]).toMatchObject({ author: 'uid-alice', route: 'wallet-buy' })
  })

  it('办公室的东西：不用球员，player_id 是空', async () => {
    fund('uid-alice', 500)
    const r = await buy('desk')
    expect(r).toEqual({ status: 200, body: { balance: 400 } })
    expect(owned()).toEqual([{ uid: 'uid-alice', item_id: 'desk', player_id: null }])
    expect(entries()).toContainEqual(expect.objectContaining({ ref: 'uid-alice:desk:' }))
  })
})

/*
 * 球员还没有角色的时候，别的群的人可以先建一个同 id 的「角色」（在他自己的群里）。
 * 不按群挡的话：他谎报「已经有了」就能让人买不了，买到的东西也写进他那一行。
 */
describe('wallet-buy：只认同一个群的角色', () => {
  it('别的群里同 id 的「角色」：不当成已经有了，也不往它里面写', async () => {
    fake.db.records = fake.db.records.filter((r) => r.kind !== 'avatar')
    fake.db.records.push({ kind: 'avatar', id: 'p-a', club_id: 'c9', deleted: false, data: { owned: ['jersey'] } })
    fund('uid-alice', 500)
    const r = await buy('jersey', 'p-a')
    expect(r).toEqual({ status: 200, body: { balance: 410 } })
    expect(avatar('p-a')?.data.owned).toEqual(['jersey'])
    expect(owned()).toEqual([{ uid: 'uid-alice', item_id: 'jersey', player_id: 'p-a' }])
  })
})
