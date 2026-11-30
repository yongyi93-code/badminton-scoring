import { beforeEach, describe, expect, it } from 'vitest'
import { createClient, fake } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'
import { openingBalances } from '../supabase/functions/_shared/opening'
import type { Match } from '../supabase/functions/_shared/coins'
import { runOpening } from '../scripts/wallet-opening'

/* ------------------------------------------------------------------ *
 * 开户余额：钱包开张时，每个人手上原来的金币搬进账本
 *
 * 三块，钉的都是「账本里真的多了哪几行、加起来多少」：
 *
 *   1. openingBalances —— 算法本身：跨群相加、花超了算 0、没主的不算、
 *      upTo 之后的场次不算
 *   2. scripts/wallet-opening.ts —— 默认只看不写；--apply 才写，跑两遍不重复；
 *      钱包没开张（start_at 是 null）不许写
 *   3. wallet-claim —— 后来才认领的球员：只有现在的主人调得动，只记一次
 * ------------------------------------------------------------------ */

installDeno({
  SUPABASE_URL: 'http://fake',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
})

const CLAIM = '../../supabase/functions/wallet-claim/index.ts'

/** 钱包开张的时刻 */
const START = 1_700_000_000_000

/* 账本的 uid 是 uuid（有外键指向 auth.users），所以假账号也得是 uuid 的样子 */
const ALICE = 'a11ce000-0000-4000-8000-000000000001'
const BOB = 'b0b00000-0000-4000-8000-000000000002'
const GONE = 'dead0000-0000-4000-8000-000000000009'
/** auth.users 里真有的账号（wallet_known_users 的假身按它答） */
let users: Set<string>
const MIN = 60_000

type Row = Record<string, unknown>
type Entry = { uid: string; amount: number; source: string; ref: string; note?: Row }

let seq = 0
/**
 * 一场单打：A 边 21:15 赢（赢家 +30），打了十分钟。
 * 每场一个球局，免得「同一组人反复赢」打折把数搅乱。
 */
function match(id: string, winner: string, loser: string, at: number, over: Row = {}): Match {
  seq++
  return {
    id,
    sessionId: `s-${id}`,
    teamA: [winner],
    teamB: [loser],
    games: [{ a: 21, b: 15 }],
    status: 'done',
    seq,
    startedAt: at,
    firstPointAt: at,
    lastPointAt: at + 10 * MIN,
    endedAt: at + 10 * MIN,
    ...over,
  } as Match
}

/* ------------------------------------------------------------------ *
 * 1. 算法
 * ------------------------------------------------------------------ */
describe('openingBalances', () => {
  const before = (n: number) => START - n * 60 * MIN

  it('一个账号在两个群各有一个球员：两边加起来', () => {
    const got = openingBalances(
      [
        { id: 'p1', ownerId: 'u1' },
        { id: 'q1', ownerId: 'u1' },
        { id: 'p2', ownerId: 'u2' },
      ],
      new Map([
        ['c1', [match('a', 'p1', 'p2', before(5)), match('b', 'p1', 'p2', before(4))]],
        ['c2', [match('c', 'q1', 'q9', before(3))]],
      ]),
      new Map(),
      START,
    )
    expect(got.get('u1')).toEqual({ amount: 90, perPlayer: { p1: 60, q1: 30 } })
    expect(got.get('u2')).toEqual({ amount: 0, perPlayer: { p2: 0 } })
  })

  it('花掉的比赚的多：这个球员算 0，不倒扣同账号的别的球员', () => {
    const got = openingBalances(
      [
        { id: 'p1', ownerId: 'u1' },
        { id: 'q1', ownerId: 'u1' },
      ],
      new Map([
        ['c1', [match('a', 'p1', 'p2', before(5))]],
        ['c2', [match('c', 'q1', 'q9', before(3))]],
      ]),
      new Map([
        ['p1', { spent: 500 }],
        ['q1', { spent: 10 }],
      ]),
      START,
    )
    expect(got.get('u1')).toEqual({ amount: 20, perPlayer: { p1: 0, q1: 20 } })
  })

  it('没有 ownerId 的球员不进结果', () => {
    const got = openingBalances(
      [{ id: 'p1', ownerId: null }, { id: 'p2' }],
      new Map([['c1', [match('a', 'p1', 'p2', before(5))]]]),
      new Map(),
      START,
    )
    expect(got.size).toBe(0)
  })

  it('upTo 之后打完的不算（那些归 wallet-settle）', () => {
    const got = openingBalances(
      [{ id: 'p1', ownerId: 'u1' }],
      new Map([
        [
          'c1',
          [
            match('a', 'p1', 'p2', before(5)),
            // 开张前开打、开张后才打完：归 settle
            match('b', 'p1', 'p2', START - 5 * MIN),
            match('c', 'p1', 'p2', START + 60 * MIN),
          ],
        ],
      ]),
      new Map(),
      START,
    )
    expect(got.get('u1')).toEqual({ amount: 30, perPlayer: { p1: 30 } })
  })
})

/* ------------------------------------------------------------------ *
 * 共用的库：两个群，三个有主的球员，一个没主，一个删了的
 * ------------------------------------------------------------------ */
const entries = () => (fake.db.wallet_entries ?? []) as unknown as Entry[]
const opening = () => entries().filter((e) => e.source === 'opening_balance')

const putMatch = (club: string, m: Match, deleted = false) =>
  fake.db.records.push({ kind: 'match', id: m.id, club_id: club, deleted, data: m })

beforeEach(() => {
  seq = 0
  fake.maxRows = null
  users = new Set([ALICE, BOB])
  fake.rpcs = {
    wallet_known_users: (a) => (a.p_uids as string[]).filter((u) => users.has(u)),
  }
  fake.tokens = { 'tok-alice': ALICE, 'tok-bob': BOB }
  fake.db = {
    wallet_config: [{ key: 'start_at', value: START }],
    wallet_entries: [],
    errors: [],
    records: [
      { kind: 'player', id: 'p-a', club_id: 'c1', deleted: false, data: { id: 'p-a', ownerId: ALICE } },
      { kind: 'player', id: 'q-a', club_id: 'c2', deleted: false, data: { id: 'q-a', ownerId: ALICE } },
      { kind: 'player', id: 'p-b', club_id: 'c1', deleted: false, data: { id: 'p-b', ownerId: BOB } },
      { kind: 'player', id: 'p-ghost', club_id: 'c1', deleted: false, data: { id: 'p-ghost', ownerId: null } },
      { kind: 'player', id: 'p-gone', club_id: 'c1', deleted: true, data: { id: 'p-gone', ownerId: GONE } },
      { kind: 'avatar', id: 'p-b', club_id: 'c1', deleted: false, data: { spent: 10 } },
    ],
  }
  /*
   * 开张前：alice 在 c1 赢 bob 两场、在 c2 赢一场；bob、ghost、gone 各赢一个没主的路人。
   * 每一场赢家的 MMR 都不比输家低，免得「爆冷双倍」把数搅乱。
   */
  putMatch('c1', match('m1', 'p-a', 'p-b', START - 500 * MIN))
  putMatch('c1', match('m2', 'p-a', 'p-b', START - 400 * MIN))
  putMatch('c1', match('m3', 'p-b', 'p-z', START - 300 * MIN))
  putMatch('c1', match('m4', 'p-ghost', 'p-y', START - 200 * MIN))
  putMatch('c1', match('m5', 'p-gone', 'p-y', START - 150 * MIN))
  putMatch('c2', match('n1', 'q-a', 'q-x', START - 100 * MIN))
  // 删掉的一场不算
  putMatch('c1', match('mx', 'p-b', 'p-a', START - 50 * MIN), true)
  // 开张后的一场归 settle
  putMatch('c1', match('m9', 'p-b', 'p-z', START + 60 * MIN))
})

/* ------------------------------------------------------------------ *
 * 2. 上线脚本
 * ------------------------------------------------------------------ */
const NOW = START + 24 * 60 * MIN

async function run(apply: boolean) {
  const lines: string[] = []
  const r = await runOpening(createClient('http://fake', 'svc') as never, {
    apply,
    now: NOW,
    log: (s: string) => lines.push(s),
  })
  return { ...r, out: lines.join('\n') }
}

describe('scripts/wallet-opening.ts', () => {
  it('默认只看不写：打印账号数、最大余额、总数和每个账号', async () => {
    const r = await run(false)
    expect(opening()).toEqual([])
    expect(r.written).toBe(0)
    // alice：c1 两胜 60 + c2 一胜 30 = 90；bob：一胜 30 − 花掉 10 = 20
    expect(r.accounts).toBe(2)
    expect(r.total).toBe(110)
    expect(r.biggest).toBe(90)
    expect(r.out).toContain(ALICE)
    expect(r.out).toContain('90')
    expect(r.out).toContain(BOB)
    expect(r.out).not.toContain(GONE)
    expect(r.out).toMatch(/--apply/)
  })

  it('--apply：一个球员一行，ref = opening:<playerId>，upTo = start_at', async () => {
    const r = await run(true)
    expect(r.written).toBe(3)
    expect(opening()).toHaveLength(3)
    expect(opening()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uid: ALICE, amount: 60, ref: 'opening:p-a' }),
        expect.objectContaining({ uid: ALICE, amount: 30, ref: 'opening:q-a' }),
        expect.objectContaining({ uid: BOB, amount: 20, ref: 'opening:p-b' }),
      ]),
    )
    expect(opening()[0].note).toMatchObject({ upTo: START })
    const sum = (uid: string) =>
      entries().filter((e) => e.uid === uid).reduce((s, e) => s + e.amount, 0)
    expect(sum(ALICE)).toBe(90)
    expect(sum(BOB)).toBe(20)
  })

  it('--apply 跑两遍：账本还是那三行，第二遍一行都没写', async () => {
    await run(true)
    const again = await run(true)
    expect(again.written).toBe(0)
    expect(opening()).toHaveLength(3)
  })

  it('start_at 是 null：只看可以（按现在算，并且说明），--apply 拒绝', async () => {
    fake.db.wallet_config = [{ key: 'start_at', value: null }]
    const dry = await run(false)
    expect(dry.upTo).toBe(NOW)
    expect(dry.out).toMatch(/start_at/)
    // 开张后那一场（bob 赢）也算进来了：bob 30 + 30 − 10 = 50
    expect(dry.total).toBe(140)
    await expect(run(true)).rejects.toThrow(/start_at/)
    expect(opening()).toEqual([])
  })

  it('一个群的比赛多过一页：翻页读全了再算', async () => {
    fake.maxRows = 2
    const r = await run(false)
    expect(r.total).toBe(110)
  })
})

describe('scripts/wallet-opening.ts：坏的 ownerId 和开门', () => {
  const addOwned = (id: string, ownerId: string) => {
    fake.db.records.push({ kind: 'player', id, club_id: 'c1', deleted: false, data: { id, ownerId } })
    putMatch('c1', match(`w-${id}`, id, 'p-z', START - 30 * MIN))
  }

  it('只看：列出账号不存在 / 不是 uuid 的球员，不算进总数', async () => {
    addOwned('p-dead', 'dead0000-0000-4000-8000-00000000000d')
    addOwned('p-junk', 'not-a-uuid')
    const r = await run(false)
    expect(r.total).toBe(110)
    expect(r.skipped).toEqual([
      { playerId: 'p-dead', ownerId: 'dead0000-0000-4000-8000-00000000000d' },
      { playerId: 'p-junk', ownerId: 'not-a-uuid' },
    ])
    expect(r.out).toContain('p-dead')
    expect(r.out).toContain('p-junk')
    expect(r.out).toMatch(/--apply 会跳过/)
  })

  it('--apply：跳过它们、照写别人，并报告；以前一个坏的就让整批失败', async () => {
    addOwned('p-dead', 'dead0000-0000-4000-8000-00000000000d')
    addOwned('p-junk', 'not-a-uuid')
    const r = await run(true)
    expect(r.written).toBe(3)
    expect(opening().map((e) => e.ref).sort()).toEqual(['opening:p-a', 'opening:p-b', 'opening:q-a'])
    expect(r.skipped).toHaveLength(2)
    expect(r.out).toMatch(/跳过没写/)
  })

  it('--apply 写完最后一步把 opened 改成 true；只看不改', async () => {
    const opened = () => fake.db.wallet_config.find((c) => c.key === 'opened')?.value
    await run(false)
    expect(opened()).toBeUndefined()
    const r = await run(true)
    expect(opened()).toBe(true)
    expect(r.out).toMatch(/opened = true/)
  })

  it('--apply 中途出错：opened 不改', async () => {
    fake.rpcs.wallet_known_users = () => {
      throw new Error('boom')
    }
    await expect(run(true)).rejects.toThrow()
    expect(fake.db.wallet_config.find((c) => c.key === 'opened')).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * 3. wallet-claim
 * ------------------------------------------------------------------ */
const call = (h: Handler, body: unknown, token?: string) =>
  hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await h(
      new Request('http://fake/wallet-claim', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })

const claim = async (playerId: unknown, token?: string) =>
  call(await load(CLAIM), { playerId }, token)

/** ghost 刚被 alice 认领 */
const adopt = (pid: string, uid: string) => {
  const r = fake.db.records.find((x) => x.kind === 'player' && x.id === pid) as { data: Row }
  r.data = { ...r.data, ownerId: uid }
}

describe('wallet-claim', () => {
  it('预检不用带令牌', async () => {
    const res = await hush(async () =>
      (await load(CLAIM))(new Request('http://fake/f', { method: 'OPTIONS' })),
    )
    expect(res.status).toBe(200)
  })

  it('不带令牌 401；没给 playerId 400；没有这个球员 404 —— 都不写', async () => {
    expect((await claim('p-a')).status).toBe(401)
    expect((await claim(undefined, 'tok-alice')).status).toBe(400)
    expect((await claim('nope', 'tok-alice')).status).toBe(404)
    expect((await claim('p-gone', 'tok-alice')).status).toBe(404)
    expect(entries()).toEqual([])
  })

  it('不是这个球员现在的主人：403，一行都没写', async () => {
    expect((await claim('p-ghost', 'tok-bob')).status).toBe(403)
    adopt('p-ghost', ALICE)
    expect((await claim('p-ghost', 'tok-bob')).status).toBe(403)
    expect(entries()).toEqual([])
  })

  it('主人认领：记一笔 opening:<playerId>，算到现在为止的全部场次', async () => {
    // ghost 开张后又赢了一场（没主的时候 settle 没记）
    putMatch('c1', match('g2', 'p-ghost', 'p-y', START + 120 * MIN))
    adopt('p-ghost', ALICE)
    const r = await claim('p-ghost', 'tok-alice')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 60, ref: 'opening:p-ghost' }] })
    expect(opening()).toEqual([
      expect.objectContaining({ uid: ALICE, amount: 60, ref: 'opening:p-ghost' }),
    ])
    expect(typeof opening()[0].note?.upTo).toBe('number')
  })

  it('认领那一笔记下它算过哪几场（note.matchIds）', async () => {
    adopt('p-ghost', ALICE)
    await claim('p-ghost', 'tok-alice')
    expect(opening()[0].note?.matchIds).toEqual(['m4'])
  })

  /*
   * matchIds 只能是认领那一刻**真算了钱**的场次（打完分出胜负、没作废）。
   * 那时还在打的、或者作废着的也挡进去的话，它后来打完 / 恢复，
   * wallet-settle 以为认领算过，这个球员就永远拿不到。
   */
  const SETTLE = '../../supabase/functions/wallet-settle/index.ts'
  const settleAs = async (matchId: string, token: string) =>
    call(await load(SETTLE), { matchId }, token)
  const matchData = (id: string) =>
    (fake.db.records.find((x) => x.kind === 'match' && x.id === id) as { data: Row }).data

  it('认领时还在打的一场（没有 endedAt）：不进 matchIds，后来打完照常记', async () => {
    fake.db.club_members = [{ club_id: 'c1', user_id: ALICE }]
    const at = START + 60 * MIN
    putMatch('c1', match('live', 'p-ghost', 'p-y', at, { status: 'playing', endedAt: undefined }))
    adopt('p-ghost', ALICE)
    await claim('p-ghost', 'tok-alice')
    expect(opening()[0].note?.matchIds).toEqual(['m4'])
    Object.assign(matchData('live'), { status: 'done', endedAt: Date.now() - MIN })
    const r = await settleAs('live', 'tok-alice')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: `live:p-ghost@${matchData('live').endedAt}` }] })
  })

  it('认领时作废着的一场：不进 matchIds，后来恢复照常记', async () => {
    fake.db.club_members = [{ club_id: 'c1', user_id: ALICE }]
    putMatch('c1', match('vd', 'p-ghost', 'p-y', START + 60 * MIN, { voidedAt: START + 80 * MIN }))
    adopt('p-ghost', ALICE)
    await claim('p-ghost', 'tok-alice')
    expect(opening()[0].note?.matchIds).toEqual(['m4'])
    matchData('vd').voidedAt = null
    const r = await settleAs('vd', 'tok-alice')
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: `vd:p-ghost@${matchData('vd').endedAt}` }] })
  })

  it('认领两次、换人再认领：都不再写', async () => {
    adopt('p-ghost', ALICE)
    await claim('p-ghost', 'tok-alice')
    const again = await claim('p-ghost', 'tok-alice')
    expect(again.body).toEqual({ entries: [] })
    adopt('p-ghost', BOB)
    const other = await claim('p-ghost', 'tok-bob')
    expect(other.status).toBe(200)
    expect(other.body).toEqual({ entries: [] })
    expect(opening()).toHaveLength(1)
  })

  it('上线脚本已经写过这个球员：认领什么都不写', async () => {
    await run(true)
    const r = await claim('p-a', 'tok-alice')
    expect(r.body).toEqual({ entries: [] })
    expect(opening()).toHaveLength(3)
  })

  it('刚建的球员（0 金币）：也写一行 0，占住 ref', async () => {
    fake.db.records.push({ kind: 'player', id: 'p-new', club_id: 'c1', deleted: false, data: { id: 'p-new', ownerId: BOB } })
    const r = await claim('p-new', 'tok-bob')
    expect(r.body).toEqual({ entries: [{ uid: BOB, amount: 0, ref: 'opening:p-new' }] })
  })

  it('start_at 是 null（钱包没开张）：什么都不写', async () => {
    fake.db.wallet_config = [{ key: 'start_at', value: null }]
    adopt('p-ghost', ALICE)
    const r = await claim('p-ghost', 'tok-alice')
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ entries: [] })
    expect(entries()).toEqual([])
  })
})

describe('wallet-claim：角色和出错', () => {
  /* 别的群里同 id 的「角色」（花掉的写成负数）不能把开户余额抬高 */
  it('只认同一个群的角色：别的群里同 id 的不算', async () => {
    fake.db.records.push({ kind: 'avatar', id: 'p-ghost', club_id: 'c9', deleted: false, data: { spent: -500 } })
    adopt('p-ghost', ALICE)
    const r = await claim('p-ghost', 'tok-alice')
    // ghost 开张前只赢过一场：30
    expect(r.body).toEqual({ entries: [{ uid: ALICE, amount: 30, ref: 'opening:p-ghost' }] })
  })

  /* 500 只回 { error: 'server' }，栈和库里的原话只进日志 */
  it('炸了：500 只回 server', async () => {
    adopt('p-ghost', ALICE)
    fake.db.wallet_config = 'boom' as never
    const r = await claim('p-ghost', 'tok-alice')
    expect(r).toEqual({ status: 500, body: { error: 'server' } })
  })
})
