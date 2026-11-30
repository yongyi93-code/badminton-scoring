import { beforeEach, describe, expect, it } from 'vitest'
import { fake } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'

/* ------------------------------------------------------------------ *
 * wallet-settle：一场球的金币记进账本
 *
 * 和 notify-auth 一样，跑的是**真的要部署上去的那份源码**，只是把
 * supabase-js 换成了假的（vite.config.ts 的 test.alias）。
 *
 * 钉的是「账本里真的多了哪几行」，不只是状态码：
 *
 *   1. 谁调得动 —— 没登录 401、不是这个群的人 403，而且一行都没写
 *   2. 记多少 —— 赢 +30、加注输 −60、太快 0、打折 ×0.5、没主人的球员不记
 *   3. 只记一次 —— 同一场调几遍，账本还是那几行
 *   4. 不倒扣 —— 负数一律走 wallet_debit，扣到 0 为止
 *   5. 作废 / 恢复 —— 冲掉**账本里真记下的那个数**，各只一次
 * ------------------------------------------------------------------ */

installDeno({
  SUPABASE_URL: 'http://fake',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
})

const FN = '../../supabase/functions/wallet-settle/index.ts'

/** 钱包开张的时刻。比赛的 endedAt 要不早于它才记账 */
const START = 1_700_000_000_000

/* 账本的 uid 是 uuid（有外键指向 auth.users），所以假账号也得是 uuid 的样子 */
const ALICE = 'a11ce000-0000-4000-8000-000000000001'
const BOB = 'b0b00000-0000-4000-8000-000000000002'
const EVE = 'e5e00000-0000-4000-8000-000000000003'
/** auth.users 里真有的账号（wallet_known_users 的假身按它答） */
let users: Set<string>
const MIN = 60_000

type Row = Record<string, unknown>
type Entry = { uid: string; amount: number; source: string; ref: string; note?: unknown }

let seq = 0
/** 一场打完的单打：A 边 21:15 赢，打了十分钟，不是碾压也不是爆冷 */
function match(id: string, over: Row = {}): Row {
  const at = (over.at as number | undefined) ?? START + 60 * MIN + seq * 20 * MIN
  seq++
  const { at: _at, ...rest } = over
  return {
    id,
    sessionId: 's1',
    teamA: ['p-a'],
    teamB: ['p-b'],
    games: [{ a: 21, b: 15 }],
    status: 'done',
    seq,
    startedAt: at,
    firstPointAt: at,
    lastPointAt: at + 10 * MIN,
    endedAt: at + 10 * MIN,
    ...rest,
  }
}

/** 摆进 records 里（kind = match，在群 c1） */
const putMatch = (data: Row, deleted = false) => {
  fake.db.records.push({ kind: 'match', id: data.id, club_id: 'c1', deleted, data })
}
const matchRow = (id: string) =>
  fake.db.records.find((r) => r.kind === 'match' && r.id === id) as {
    data: Row
    deleted: boolean
  }

const entries = () => fake.db.wallet_entries as unknown as Entry[]

/**
 * 一笔的 ref：<matchId>:<playerId>@<这一场现在的 endedAt>[后缀]。
 * 要在 endedAt 被改掉（重开）之前取。
 */
const R = (mid: string, pid: string, tail = '') =>
  `${mid}:${pid}@${String(matchRow(mid).data.endedAt)}${tail}`
const matchEntries = () => entries().filter((e) => e.source === 'rally_match')
/** 这个人从比赛里净得了多少（只算 rally_match） */
const net = (uid: string) =>
  matchEntries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)

const call = (h: Handler, body: unknown, token?: string) =>
  hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await h(
      new Request('http://fake/wallet-settle', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })

const settle = async (matchId: string, token = 'tok-alice') =>
  call(await load(FN), { matchId }, token)

/** 给某人账上先放一笔钱（开户余额） */
const fund = (uid: string, amount: number) =>
  entries().push({ uid, amount, source: 'opening_balance', ref: `opening:${uid}` })

beforeEach(() => {
  seq = 0
  fake.maxRows = null
  fake.tokens = {
    'tok-alice': ALICE,
    'tok-bob': BOB,
    'tok-eve': EVE,
  }
  fake.db = {
    club_members: [
      { club_id: 'c1', user_id: ALICE },
      { club_id: 'c1', user_id: BOB },
      { club_id: 'c2', user_id: EVE },
    ],
    wallet_config: [{ key: 'start_at', value: START }],
    /*
     * 上线脚本给开张时有主的两个球员写的开户那一笔（0 金币，upTo = start_at）。
     * 没有这一笔的球员 settle 不记 —— 等认领（wallet-claim）一起算
     */
    wallet_entries: [
      { uid: ALICE, amount: 0, source: 'opening_balance', ref: 'opening:p-a', note: { playerId: 'p-a', upTo: START } },
      { uid: BOB, amount: 0, source: 'opening_balance', ref: 'opening:p-b', note: { playerId: 'p-b', upTo: START } },
    ],
    errors: [],
    records: [
      { kind: 'player', id: 'p-a', club_id: 'c1', deleted: false, data: { name: '阿丽', ownerId: ALICE } },
      { kind: 'player', id: 'p-b', club_id: 'c1', deleted: false, data: { name: '阿博', ownerId: BOB } },
      { kind: 'player', id: 'p-ghost', club_id: 'c1', deleted: false, data: { name: '没主的', ownerId: null } },
    ],
  }
  /*
   * wallet_debit 的假身：和 033 里那个 SQL 函数同一个规矩 ——
   * ref 已经有了就返回 0；否则扣 min(要扣的, 余额)，0 就不写。
   */
  users = new Set([ALICE, BOB, EVE])
  fake.rpcs = {
    /* wallet_known_users 的假身：给的 uid 里 auth.users 真有的那几个 */
    wallet_known_users: (a) => (a.p_uids as string[]).filter((u) => users.has(u)),
    wallet_debit: (a) => {
      const { p_uid, p_amount, p_source, p_ref, p_note } = a as {
        p_uid: string
        p_amount: number
        p_source: string
        p_ref: string
        p_note: unknown
      }
      if (entries().some((e) => e.source === p_source && e.ref === p_ref)) return 0
      const bal = entries()
        .filter((e) => e.uid === p_uid)
        .reduce((s, e) => s + e.amount, 0)
      const take = Math.min(p_amount, Math.max(bal, 0))
      if (take <= 0) return 0
      entries().push({ uid: p_uid, amount: -take, source: p_source, ref: p_ref, note: p_note })
      return take
    },
  }
})

describe('wallet-settle：谁调得动', () => {
  it('预检不用带令牌', async () => {
    const res = await hush(async () =>
      (await load(FN))(new Request('http://fake/f', { method: 'OPTIONS' })),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('不带令牌 401，一行都没写', async () => {
    putMatch(match('m1'))
    const r = await call(await load(FN), { matchId: 'm1' })
    expect(r.status).toBe(401)
    expect(matchEntries()).toEqual([])
  })

  it('认不出的令牌（anon key）401', async () => {
    putMatch(match('m1'))
    expect((await settle('m1', 'anon-key')).status).toBe(401)
    expect(matchEntries()).toEqual([])
  })

  /* 不是这个群的人能结算的话，就能替别的群的人「催」账本 —— 不该有这个口子 */
  it('不是这个群的人 403，一行都没写', async () => {
    putMatch(match('m1'))
    expect((await settle('m1', 'tok-eve')).status).toBe(403)
    expect(matchEntries()).toEqual([])
  })

  it('没给 matchId 400；查不到这场 404', async () => {
    expect((await call(await load(FN), {}, 'tok-alice')).status).toBe(400)
    expect((await settle('nope')).status).toBe(404)
    expect(matchEntries()).toEqual([])
  })
})

describe('wallet-settle：记多少', () => {
  it('普通的一场：赢家的主人 +30，输家没有行', async () => {
    putMatch(match('m1'))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
    expect(matchEntries()).toEqual([
      expect.objectContaining({ uid: ALICE, amount: 30, source: 'rally_match', ref: R('m1', 'p-a') }),
    ])
  })

  it('调两遍还是一人一行，第二遍返回空', async () => {
    putMatch(match('m1'))
    await settle('m1')
    const r = await settle('m1', 'tok-bob')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(matchEntries()).toHaveLength(1)
  })

  /*
   * 加注输：重放里 bob 先得有 60 可扣（之前赢过两场，开张之前打的），
   * 账上也得有钱 —— 两层封底都过了，才是 −60。
   */
  const stakedLoss = () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
  }

  it('加注输：输家的主人 −60（走 wallet_debit）', async () => {
    stakedLoss()
    fund(BOB, 100)
    const r = await settle('m1')
    expect(r.body?.entries).toEqual(
      expect.arrayContaining([
        { uid: ALICE, amount: 60, ref: R('m1', 'p-a') },
        { uid: BOB, amount: -60, ref: R('m1', 'p-b') },
      ]),
    )
    expect(matchEntries().find((e) => e.ref === R('m1', 'p-b'))?.amount).toBe(-60)
  })

  it('加注输但账上只剩 20：只扣 20，余额不会变负', async () => {
    stakedLoss()
    fund(BOB, 20)
    const r = await settle('m1')
    expect(r.body?.entries).toContainEqual({ uid: BOB, amount: -20, ref: R('m1', 'p-b') })
    const bal = entries().filter((e) => e.uid === BOB).reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(0)
  })

  it('加注输但账上是 0：不写行', async () => {
    stakedLoss()
    const r = await settle('m1')
    expect(r.body?.entries).toEqual([{ uid: ALICE, amount: 60, ref: R('m1', 'p-a') }])
    expect(matchEntries().some((e) => e.uid === BOB)).toBe(false)
  })

  it('打得太快（tooQuick）：一行都没有', async () => {
    const m = match('m1')
    m.lastPointAt = (m.startedAt as number) + MIN
    putMatch(m)
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [] })
    expect(matchEntries()).toEqual([])
  })

  it('开张之前打完的：一行都没有（开户余额已经算过了）', async () => {
    putMatch(match('m1', { at: START - 60 * MIN }))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(matchEntries()).toEqual([])
  })

  it('start_at 还是 null（钱包没开张）：什么都不写', async () => {
    fake.db.wallet_config = [{ key: 'start_at', value: null }]
    putMatch(match('m1'))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(matchEntries()).toEqual([])
  })

  it('没有 ownerId 的球员不记；同队有主人的照记', async () => {
    putMatch(match('m1', { teamA: ['p-a', 'p-ghost'], teamB: ['p-b', 'p-x'] }))
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
    expect(matchEntries().map((e) => e.ref)).toEqual([R('m1', 'p-a')])
  })

  /*
   * 同一个球局里同一组人第六次这样赢（repeats = 5）：打五折 → +15。
   * 第五次（repeats = 4）还是全价，拿来对照。
   */
  it('同一组人反复赢：第六场打五折 +15', async () => {
    for (let i = 1; i <= 6; i++) putMatch(match(`r${i}`))
    expect((await settle('r5')).body).toEqual({
      entries: [{ uid: ALICE, amount: 30, ref: R('r5', 'p-a') }],
    })
    expect((await settle('r6')).body).toEqual({
      entries: [{ uid: ALICE, amount: 15, ref: R('r6', 'p-a') }],
    })
  })

  /*
   * 线上 PostgREST 一次最多回 1000 行，多的悄悄截掉。这里把上限压到 2：
   * 函数不翻页的话只看得到 r1、r2，r6 根本不在重放里 → 一行都不记；
   * 翻页读全了，r6 是第六次（repeats = 5）→ +15。
   */
  it('一个群的比赛多过一页：翻页读全了再重放', async () => {
    fake.maxRows = 2
    for (let i = 1; i <= 6; i++) putMatch(match(`r${i}`))
    expect((await settle('r6')).body).toEqual({
      entries: [{ uid: ALICE, amount: 15, ref: R('r6', 'p-a') }],
    })
  })

  it('友谊赛不进账', async () => {
    putMatch(match('m1', { friendly: true }))
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(matchEntries()).toEqual([])
  })

  /*
   * 球员后来才被认领（wallet-claim）：开户那一笔已经把 upTo 之前打完的
   * 场次算进去了。登录后的补结（startWallet）会再来结那些场次 ——
   * 这时它已经有主了，不挡的话同一场就记两次。
   */
  const claimed = (pid: string, uid: string, upTo: number, matchIds?: string[]) => {
    const r = fake.db.records.find((x) => x.kind === 'player' && x.id === pid) as { data: Row }
    r.data = { ...r.data, ownerId: uid }
    entries().push({
      uid,
      amount: 30,
      source: 'opening_balance',
      ref: `opening:${pid}`,
      note: matchIds ? { playerId: pid, upTo, matchIds } : { playerId: pid, upTo },
    })
  }

  it('开户余额已经算过的场次（在 note.matchIds 里）：这个球员不再记，别人照记', async () => {
    putMatch(match('m1', { teamA: ['p-a', 'p-ghost'], teamB: ['p-b', 'p-x'] }))
    claimed('p-ghost', EVE, START + 200 * MIN, ['m1'])
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
    expect(matchEntries().map((e) => e.ref)).toEqual([R('m1', 'p-a')])
  })

  /*
   * 认领那一刻库里还没有这一场（别人的手机晚推上来，或者手机时钟比服务器慢）：
   * endedAt 虽然早于 upTo，但认领没算过它 —— 只按 matchIds 认，照常记。
   */
  it('认领之后才推上来、endedAt 却早于 upTo 的场次：认领没算过，照常记', async () => {
    putMatch(match('late', { teamA: ['p-ghost'], at: START + 100 * MIN }))
    claimed('p-ghost', EVE, START + 200 * MIN, [])
    const r = await settle('late')
    expect(r.body).toEqual({ entries: [{ uid: EVE, amount: 30, ref: R('late', 'p-ghost') }] })
  })

  it('上线脚本那一笔（没有 matchIds）：按 upTo 挡', async () => {
    putMatch(match('m1', { teamA: ['p-ghost'], at: START + 100 * MIN }))
    claimed('p-ghost', EVE, START + 200 * MIN)
    expect((await settle('m1')).body).toEqual({ entries: [] })
  })

  it('认领之后才打完的场次：照常记', async () => {
    putMatch(match('m1', { teamA: ['p-ghost'], at: START + 300 * MIN }))
    claimed('p-ghost', EVE, START + 200 * MIN)
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: EVE, amount: 30, ref: R('m1', 'p-ghost') }] })
  })
})

describe('wallet-settle：作废和恢复', () => {
  it('结算后作废：一行 …:void −30，再调不再加', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: R('m1', 'p-a', ':void') }] })
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(matchEntries().map((e) => [e.ref, e.amount])).toEqual([
      [R('m1', 'p-a'), 30],
      [R('m1', 'p-a', ':void'), -30],
    ])
  })

  it('记录被删（deleted）也一样冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').deleted = true
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: R('m1', 'p-a', ':void') }] })
  })

  /*
   * 「重开」（SessionBoard 的 reopenMatch）会把 endedAt 清掉。之后再删掉
   * 这一场，结算过的 +30 照样得冲 —— 冲账不看 endedAt。
   */
  it('结算后重开（endedAt 没了）再删掉：照样冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    const voidRef = R('m1', 'p-a', ':void')
    delete matchRow('m1').data.endedAt
    matchRow('m1').deleted = true
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: voidRef }] })
  })

  /*
   * 结算后重开、把阿丽换成别人（swapPlayer）、再删掉：阿丽那 +30
   * 已经不在场上的人名单里了，但账本里有 —— 得按这一场找，不按现在的阵容找。
   */
  it('结算后换了人再删掉：被换下去的人那一笔也冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.teamA = ['p-ghost']
    matchRow('m1').deleted = true
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: R('m1', 'p-a', ':void') }] })
  })

  it('作废冲回也不倒扣：+30 已经花掉 20，只冲回 10', async () => {
    putMatch(match('m1'))
    await settle('m1')
    entries().push({ uid: ALICE, amount: -20, source: 'spend_shop', ref: 'buy1' })
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -10, ref: R('m1', 'p-a', ':void') }] })
  })

  it('加注输 −60 被作废：还回 +60（照账本上记的那个数）', async () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
    fund(BOB, 25)
    await settle('m1')
    // 只扣到了 25
    expect(matchEntries().find((e) => e.ref === R('m1', 'p-b'))?.amount).toBe(-25)
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body?.entries).toEqual(
      expect.arrayContaining([
        { uid: ALICE, amount: -60, ref: R('m1', 'p-a', ':void') },
        { uid: BOB, amount: 25, ref: R('m1', 'p-b', ':void') },
      ]),
    )
  })

  it('作废后恢复：…:unvoid 把原来那个数记回去，只记一次', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a', ':unvoid') }] })
    expect((await settle('m1')).body).toEqual({ entries: [] })
    const sum = matchEntries().reduce((s, e) => s + e.amount, 0)
    expect(sum).toBe(30)
  })

  /*
   * 作废那一笔只冲到 −10（钱花掉了），恢复就记回 +10，不是 +30 ——
   * 记回 +30 的话这一场净赚 50，凭空多出 20。
   * 恢复之后余额 = 赚的 30 − 花的 20 = 10，和没作废过一样。
   */
  it('作废只冲到 −10 的，恢复也只记回 +10', async () => {
    putMatch(match('m1'))
    await settle('m1')
    entries().push({ uid: ALICE, amount: -20, source: 'spend_shop', ref: 'buy1' })
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 10, ref: R('m1', 'p-a', ':unvoid') }] })
    const bal = entries().filter((e) => e.uid === ALICE).reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(10)
  })

  it('加注输 −60 作废还回 +60，恢复再扣回 −60', async () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
    fund(BOB, 100)
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    const r = await settle('m1')
    expect(r.body?.entries).toContainEqual({ uid: BOB, amount: -60, ref: R('m1', 'p-b', ':unvoid') })
    const bal = entries().filter((e) => e.uid === BOB).reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(40)
  })

  /* 第二轮冲账用 :void2，记回用 :unvoid2 —— 每一轮各一次 */
  it('作废 → 恢复 → 又作废 → 又恢复：每一轮都冲 / 记回一次，净额跟着走', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 2000 * MIN
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: R('m1', 'p-a', ':void2') }] })
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(net(ALICE)).toBe(0)
    matchRow('m1').data.voidedAt = null
    expect((await settle('m1')).body).toEqual({
      entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a', ':unvoid2') }],
    })
    expect(net(ALICE)).toBe(30)
    expect(fake.db.errors).toEqual([])
  })

  it('没结算过就作废：什么都不写', async () => {
    putMatch(match('m1', { voidedAt: START + 999 * MIN }))
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(matchEntries()).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * 认领（wallet-claim）和结算不能把同一场记两次
 *
 * 认领把这个球员到那一刻为止的全部场次算进开户那一笔；结算要是在认领
 * 之前就先记了，认领时再算一次就重复了。所以结算只记**已经有开户那一笔**
 * 的球员，没有的等认领一起算。
 * ------------------------------------------------------------------ */
describe('wallet-settle：和认领、上线脚本接得上', () => {
  const CLAIM = '../../supabase/functions/wallet-claim/index.ts'
  const claim = async (playerId: string, token: string) =>
    hush(async () => {
      const res = await (await load(CLAIM))(
        new Request('http://fake/wallet-claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ playerId }),
        }),
      )
      return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
    })
  const total = (uid: string) => entries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)
  const adopt = (pid: string, uid: string) => {
    const r = fake.db.records.find((x) => x.kind === 'player' && x.id === pid) as { data: Row }
    r.data = { ...r.data, ownerId: uid }
  }

  it('有主但还没有开户那一笔的球员：结算不记，同队有开户那一笔的照记', async () => {
    adopt('p-ghost', EVE)
    putMatch(match('m1', { teamA: ['p-a', 'p-ghost'], teamB: ['p-b', 'p-x'] }))
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
  })

  /*
   * 评审给的那一串：认领失败 → 队友的手机结了这一场 → 下次启动重试认领。
   * 以前结算先记了 +30，认领再把这一场算进开户余额，同一场拿两次。
   */
  it('认领失败、队友先结了、再重试认领：这一场只算一次', async () => {
    adopt('p-ghost', EVE)
    putMatch(match('m1', { teamA: ['p-ghost'], teamB: ['p-b'] }))
    await settle('m1', 'tok-bob')
    expect(total(EVE)).toBe(0)
    const c = await claim('p-ghost', 'tok-eve')
    expect(c.status).toBe(200)
    expect(total(EVE)).toBe(30)
    // 认领之后再结、补结：都不再记
    await settle('m1', 'tok-bob')
    await settle('m1', 'tok-alice')
    expect(total(EVE)).toBe(30)
    // 认领之后打完的下一场照常记
    putMatch(match('m2', { teamA: ['p-ghost'], teamB: ['p-b'], sessionId: 's2' }))
    expect((await settle('m2')).body).toEqual({ entries: [{ uid: EVE, amount: 30, ref: R('m2', 'p-ghost') }] })
    expect(total(EVE)).toBe(60)
  })

  /*
   * 上线那一段：start_at 填了、--apply 还没跑。这时打完的场次结算什么都不记
   * （还没有开户那一笔）；--apply 写的开户那一笔 upTo = start_at，挡不住这些
   * 场次 —— 之后的结算 / 补结照常记，不会丢。
   */
  it('start_at 和 --apply 之间打完的场次：那时不记，--apply 之后再结照常记', async () => {
    fake.db.wallet_entries = []
    putMatch(match('m1'))
    expect((await settle('m1')).body).toEqual({ entries: [] })
    const { runOpening } = await import('../scripts/wallet-opening')
    const { createClient } = await import('./edge-fakes/supabase')
    await runOpening(createClient('http://fake', 'svc') as never, {
      apply: true,
      now: START + 999 * MIN,
      log: () => {},
    })
    expect(entries().filter((e) => e.source === 'opening_balance')).toHaveLength(2)
    expect((await settle('m1')).body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
  })
})

/* ------------------------------------------------------------------ *
 * 重开、改比分 / 换人、再打完：每一笔挂在它来自的那一次打完上
 * ------------------------------------------------------------------ */
describe('wallet-settle：重开之后再打完', () => {
  const reopen = (mid: string) => {
    const d = matchRow(mid).data
    d.status = 'playing'
    delete d.endedAt
  }
  const reEnd = (mid: string, patch: Row = {}) => {
    const d = matchRow(mid).data
    Object.assign(d, patch, { status: 'done', endedAt: (d.lastPointAt as number) + 7 * MIN })
  }
  const flipped = { games: [{ a: 15, b: 21 }] }

  it('重开（还没再打完）：原来那几笔冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    const voidRef = R('m1', 'p-a', ':void')
    reopen('m1')
    expect((await settle('m1')).body).toEqual({ entries: [{ uid: ALICE, amount: -30, ref: voidRef }] })
    expect(net(ALICE)).toBe(0)
  })

  it('重开 → 翻了赢家 → 再打完：只有新赢家净 +30，原来的赢家净 0', async () => {
    putMatch(match('m1'))
    await settle('m1')
    reopen('m1')
    await settle('m1')
    reEnd('m1', flipped)
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: BOB, amount: 30, ref: R('m1', 'p-b') }] })
    expect(net(ALICE)).toBe(0)
    expect(net(BOB)).toBe(30)
    // 再调不再动
    expect((await settle('m1')).body).toEqual({ entries: [] })
  })

  /* 重开的那一下没人结（手机离线）：再打完那一次一起冲旧的、记新的 */
  it('重开时没结、直接翻了赢家再打完：一次调用冲旧记新', async () => {
    putMatch(match('m1'))
    await settle('m1')
    reopen('m1')
    reEnd('m1', flipped)
    await settle('m1')
    expect(net(ALICE)).toBe(0)
    expect(net(BOB)).toBe(30)
  })

  it('重开 → 比分没变 → 再打完：还是净 +30（冲一次、记一次）', async () => {
    putMatch(match('m1'))
    await settle('m1')
    reopen('m1')
    await settle('m1')
    reEnd('m1')
    await settle('m1')
    expect(net(ALICE)).toBe(30)
    expect(net(BOB)).toBe(0)
  })

  it('重开 → 换人 → 再打完：换下去的人净 0，换上来的人 +30', async () => {
    fake.db.records.push({ kind: 'player', id: 'p-c', club_id: 'c1', deleted: false, data: { ownerId: EVE } })
    entries().push({ uid: EVE, amount: 0, source: 'opening_balance', ref: 'opening:p-c', note: { playerId: 'p-c', upTo: START } })
    putMatch(match('m1'))
    await settle('m1')
    reopen('m1')
    reEnd('m1', { teamA: ['p-c'] })
    await settle('m1')
    expect(net(ALICE)).toBe(0)
    expect(net(EVE)).toBe(30)
    expect(net(BOB)).toBe(0)
  })

  /* 加注输的人翻成赢家：原来的 −60 还回去、这一次 +60 */
  it('加注输翻成赢：原来扣的还回去，这一次照新结果记', async () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
    fund(BOB, 100)
    await settle('m1')
    expect(net(BOB)).toBe(-60)
    reopen('m1')
    reEnd('m1', flipped)
    await settle('m1')
    expect(net(BOB)).toBeGreaterThan(0)
    expect(matchEntries().filter((e) => e.uid === BOB && e.ref.endsWith(':void'))).toEqual([
      expect.objectContaining({ amount: 60 }),
    ])
  })
})

describe('wallet-settle：别的群的人、坏的 ownerId、出错', () => {
  /*
   * eve 只在 c2。她在 c2 编一场「加注输」，名单里写上 c1 的 p-b（bob 的球员），
   * 前面再编两场让 p-b 在 c2 的重放里「有钱可扣」。不按群挡的话 bob 被扣 60。
   */
  it('别的群里编的一场点名本群球员：一分都不扣', async () => {
    fake.db.records.push({ kind: 'player', id: 'p-e', club_id: 'c2', deleted: false, data: { ownerId: EVE } })
    entries().push({ uid: EVE, amount: 0, source: 'opening_balance', ref: 'opening:p-e', note: { playerId: 'p-e', upTo: START } })
    const put2 = (data: Row) => fake.db.records.push({ kind: 'match', id: data.id, club_id: 'c2', deleted: false, data })
    put2(match('x1', { teamA: ['p-b'], teamB: ['p-e'], sessionId: 'e0', at: START - 300 * MIN }))
    put2(match('x2', { teamA: ['p-b'], teamB: ['p-e'], sessionId: 'e00', at: START - 200 * MIN }))
    put2(match('x3', { teamA: ['p-e'], teamB: ['p-b'], staked: true, stakeBy: 'p-e', stakeOk: ['p-b'] }))
    fund(BOB, 100)
    const r = await settle('x3', 'tok-eve')
    expect(r.status).toBe(200)
    expect(matchEntries().filter((e) => e.uid === BOB)).toEqual([])
    expect(total(BOB)).toBe(100)
  })
  const total = (uid: string) => entries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)

  it('ownerId 是注销了的账号 / 不是 uuid：跳过它、留一条 errors，同一场别人照记', async () => {
    const gone = 'dead0000-0000-4000-8000-000000000009'
    fake.db.records.push(
      { kind: 'player', id: 'p-gone', club_id: 'c1', deleted: false, data: { ownerId: gone } },
      { kind: 'player', id: 'p-junk', club_id: 'c1', deleted: false, data: { ownerId: 'not-a-uuid' } },
    )
    entries().push(
      { uid: gone, amount: 0, source: 'opening_balance', ref: 'opening:p-gone', note: { playerId: 'p-gone', upTo: START } },
      { uid: 'not-a-uuid', amount: 0, source: 'opening_balance', ref: 'opening:p-junk', note: { playerId: 'p-junk', upTo: START } },
    )
    putMatch(match('m1', { teamA: ['p-a', 'p-gone'], teamB: ['p-b', 'p-x'] }))
    putMatch(match('m2', { teamA: ['p-junk', 'p-a'], teamB: ['p-b', 'p-x'], sessionId: 's2' }))
    expect((await settle('m1')).body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m1', 'p-a') }] })
    expect((await settle('m2')).body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: R('m2', 'p-a') }] })
    expect(matchEntries().some((e) => e.uid === gone || e.uid === 'not-a-uuid')).toBe(false)
    expect(fake.db.errors.map((e) => e.fingerprint)).toEqual([
      'wallet-settle:owner:p-gone',
      'wallet-settle:owner:p-junk',
    ])
  })

  /* 500 只回 { error: 'server' }，栈和数据库的原话只进日志 */
  it('炸了：500 只回 server，不带栈和库里的原话', async () => {
    delete fake.rpcs.wallet_known_users
    putMatch(match('m1'))
    const r = await settle('m1')
    expect(r).toEqual({ status: 500, body: { error: 'server' } })
  })
})
