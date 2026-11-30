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
const matchEntries = () => entries().filter((e) => e.source === 'rally_match')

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
    'tok-alice': 'uid-alice',
    'tok-bob': 'uid-bob',
    'tok-eve': 'uid-eve',
  }
  fake.db = {
    club_members: [
      { club_id: 'c1', user_id: 'uid-alice' },
      { club_id: 'c1', user_id: 'uid-bob' },
      { club_id: 'c2', user_id: 'uid-eve' },
    ],
    wallet_config: [{ key: 'start_at', value: START }],
    wallet_entries: [],
    errors: [],
    records: [
      { kind: 'player', id: 'p-a', club_id: 'c1', deleted: false, data: { name: '阿丽', ownerId: 'uid-alice' } },
      { kind: 'player', id: 'p-b', club_id: 'c1', deleted: false, data: { name: '阿博', ownerId: 'uid-bob' } },
      { kind: 'player', id: 'p-ghost', club_id: 'c1', deleted: false, data: { name: '没主的', ownerId: null } },
    ],
  }
  /*
   * wallet_debit 的假身：和 033 里那个 SQL 函数同一个规矩 ——
   * ref 已经有了就返回 0；否则扣 min(要扣的, 余额)，0 就不写。
   */
  fake.rpcs = {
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
    expect(entries()).toEqual([])
  })

  it('认不出的令牌（anon key）401', async () => {
    putMatch(match('m1'))
    expect((await settle('m1', 'anon-key')).status).toBe(401)
    expect(entries()).toEqual([])
  })

  /* 不是这个群的人能结算的话，就能替别的群的人「催」账本 —— 不该有这个口子 */
  it('不是这个群的人 403，一行都没写', async () => {
    putMatch(match('m1'))
    expect((await settle('m1', 'tok-eve')).status).toBe(403)
    expect(entries()).toEqual([])
  })

  it('没给 matchId 400；查不到这场 404', async () => {
    expect((await call(await load(FN), {}, 'tok-alice')).status).toBe(400)
    expect((await settle('nope')).status).toBe(404)
    expect(entries()).toEqual([])
  })
})

describe('wallet-settle：记多少', () => {
  it('普通的一场：赢家的主人 +30，输家没有行', async () => {
    putMatch(match('m1'))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: 30, ref: 'm1:p-a' }] })
    expect(matchEntries()).toEqual([
      expect.objectContaining({ uid: 'uid-alice', amount: 30, source: 'rally_match', ref: 'm1:p-a' }),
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
    fund('uid-bob', 100)
    const r = await settle('m1')
    expect(r.body?.entries).toEqual(
      expect.arrayContaining([
        { uid: 'uid-alice', amount: 60, ref: 'm1:p-a' },
        { uid: 'uid-bob', amount: -60, ref: 'm1:p-b' },
      ]),
    )
    expect(matchEntries().find((e) => e.ref === 'm1:p-b')?.amount).toBe(-60)
  })

  it('加注输但账上只剩 20：只扣 20，余额不会变负', async () => {
    stakedLoss()
    fund('uid-bob', 20)
    const r = await settle('m1')
    expect(r.body?.entries).toContainEqual({ uid: 'uid-bob', amount: -20, ref: 'm1:p-b' })
    const bal = entries().filter((e) => e.uid === 'uid-bob').reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(0)
  })

  it('加注输但账上是 0：不写行', async () => {
    stakedLoss()
    const r = await settle('m1')
    expect(r.body?.entries).toEqual([{ uid: 'uid-alice', amount: 60, ref: 'm1:p-a' }])
    expect(matchEntries().some((e) => e.uid === 'uid-bob')).toBe(false)
  })

  it('打得太快（tooQuick）：一行都没有', async () => {
    const m = match('m1')
    m.lastPointAt = (m.startedAt as number) + MIN
    putMatch(m)
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
  })

  it('开张之前打完的：一行都没有（开户余额已经算过了）', async () => {
    putMatch(match('m1', { at: START - 60 * MIN }))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
  })

  it('start_at 还是 null（钱包没开张）：什么都不写', async () => {
    fake.db.wallet_config = [{ key: 'start_at', value: null }]
    putMatch(match('m1'))
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
  })

  it('没有 ownerId 的球员不记；同队有主人的照记', async () => {
    putMatch(match('m1', { teamA: ['p-a', 'p-ghost'], teamB: ['p-b', 'p-x'] }))
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: 30, ref: 'm1:p-a' }] })
    expect(matchEntries().map((e) => e.ref)).toEqual(['m1:p-a'])
  })

  /*
   * 同一个球局里同一组人第六次这样赢（repeats = 5）：打五折 → +15。
   * 第五次（repeats = 4）还是全价，拿来对照。
   */
  it('同一组人反复赢：第六场打五折 +15', async () => {
    for (let i = 1; i <= 6; i++) putMatch(match(`r${i}`))
    expect((await settle('r5')).body).toEqual({
      entries: [{ uid: 'uid-alice', amount: 30, ref: 'r5:p-a' }],
    })
    expect((await settle('r6')).body).toEqual({
      entries: [{ uid: 'uid-alice', amount: 15, ref: 'r6:p-a' }],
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
      entries: [{ uid: 'uid-alice', amount: 15, ref: 'r6:p-a' }],
    })
  })

  it('友谊赛不进账', async () => {
    putMatch(match('m1', { friendly: true }))
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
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
    claimed('p-ghost', 'uid-eve', START + 200 * MIN, ['m1'])
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: 30, ref: 'm1:p-a' }] })
    expect(matchEntries().map((e) => e.ref)).toEqual(['m1:p-a'])
  })

  /*
   * 认领那一刻库里还没有这一场（别人的手机晚推上来，或者手机时钟比服务器慢）：
   * endedAt 虽然早于 upTo，但认领没算过它 —— 只按 matchIds 认，照常记。
   */
  it('认领之后才推上来、endedAt 却早于 upTo 的场次：认领没算过，照常记', async () => {
    putMatch(match('late', { teamA: ['p-ghost'], at: START + 100 * MIN }))
    claimed('p-ghost', 'uid-eve', START + 200 * MIN, [])
    const r = await settle('late')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-eve', amount: 30, ref: 'late:p-ghost' }] })
  })

  it('上线脚本那一笔（没有 matchIds）：按 upTo 挡', async () => {
    putMatch(match('m1', { teamA: ['p-ghost'], at: START + 100 * MIN }))
    claimed('p-ghost', 'uid-eve', START + 200 * MIN)
    expect((await settle('m1')).body).toEqual({ entries: [] })
  })

  it('认领之后才打完的场次：照常记', async () => {
    putMatch(match('m1', { teamA: ['p-ghost'], at: START + 300 * MIN }))
    claimed('p-ghost', 'uid-eve', START + 200 * MIN)
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-eve', amount: 30, ref: 'm1:p-ghost' }] })
  })
})

describe('wallet-settle：作废和恢复', () => {
  it('结算后作废：一行 …:void −30，再调不再加', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: -30, ref: 'm1:p-a:void' }] })
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(matchEntries().map((e) => [e.ref, e.amount])).toEqual([
      ['m1:p-a', 30],
      ['m1:p-a:void', -30],
    ])
  })

  it('记录被删（deleted）也一样冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').deleted = true
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: -30, ref: 'm1:p-a:void' }] })
  })

  /*
   * 「重开」（SessionBoard 的 reopenMatch）会把 endedAt 清掉。之后再删掉
   * 这一场，结算过的 +30 照样得冲 —— 冲账不看 endedAt。
   */
  it('结算后重开（endedAt 没了）再删掉：照样冲掉', async () => {
    putMatch(match('m1'))
    await settle('m1')
    delete matchRow('m1').data.endedAt
    matchRow('m1').deleted = true
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: -30, ref: 'm1:p-a:void' }] })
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
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: -30, ref: 'm1:p-a:void' }] })
  })

  it('作废冲回也不倒扣：+30 已经花掉 20，只冲回 10', async () => {
    putMatch(match('m1'))
    await settle('m1')
    entries().push({ uid: 'uid-alice', amount: -20, source: 'spend_shop', ref: 'buy1' })
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: -10, ref: 'm1:p-a:void' }] })
  })

  it('加注输 −60 被作废：还回 +60（照账本上记的那个数）', async () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
    fund('uid-bob', 25)
    await settle('m1')
    // 只扣到了 25
    expect(matchEntries().find((e) => e.ref === 'm1:p-b')?.amount).toBe(-25)
    matchRow('m1').data.voidedAt = START + 999 * MIN
    const r = await settle('m1')
    expect(r.body?.entries).toEqual(
      expect.arrayContaining([
        { uid: 'uid-alice', amount: -60, ref: 'm1:p-a:void' },
        { uid: 'uid-bob', amount: 25, ref: 'm1:p-b:void' },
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
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: 30, ref: 'm1:p-a:unvoid' }] })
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
    entries().push({ uid: 'uid-alice', amount: -20, source: 'spend_shop', ref: 'buy1' })
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    const r = await settle('m1')
    expect(r.body).toEqual({ entries: [{ uid: 'uid-alice', amount: 10, ref: 'm1:p-a:unvoid' }] })
    const bal = entries().filter((e) => e.uid === 'uid-alice').reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(10)
  })

  it('加注输 −60 作废还回 +60，恢复再扣回 −60', async () => {
    putMatch(match('old1', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's0', at: START - 300 * MIN }))
    putMatch(match('old2', { teamA: ['p-b'], teamB: ['p-a'], sessionId: 's00', at: START - 200 * MIN }))
    putMatch(match('m1', { staked: true, stakeBy: 'p-a', stakeOk: ['p-b'] }))
    fund('uid-bob', 100)
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    const r = await settle('m1')
    expect(r.body?.entries).toContainEqual({ uid: 'uid-bob', amount: -60, ref: 'm1:p-b:unvoid' })
    const bal = entries().filter((e) => e.uid === 'uid-bob').reduce((s, e) => s + e.amount, 0)
    expect(bal).toBe(40)
  })

  it('恢复之后又作废：v1 不处理，不写账，记一条 errors', async () => {
    putMatch(match('m1'))
    await settle('m1')
    matchRow('m1').data.voidedAt = START + 999 * MIN
    await settle('m1')
    matchRow('m1').data.voidedAt = null
    await settle('m1')
    const before = matchEntries().length
    matchRow('m1').data.voidedAt = START + 2000 * MIN
    const r = await settle('m1')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(matchEntries()).toHaveLength(before)
    expect(fake.db.errors).toHaveLength(1)
    expect(fake.db.errors[0]).toMatchObject({ author: 'uid-alice' })
    expect(String(fake.db.errors[0].message)).toContain('m1')
  })

  it('没结算过就作废：什么都不写', async () => {
    putMatch(match('m1', { voidedAt: START + 999 * MIN }))
    expect((await settle('m1')).body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
  })
})
