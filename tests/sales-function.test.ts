import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, salesRpcs } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'
import { phoneHash, seal, unseal } from '../supabase/functions/_shared/seal'
import { mytDate } from '../supabase/functions/_shared/sales'

/* ------------------------------------------------------------------ *
 * 销售部 Edge Function（sales）：加入、座位、池子、报结果、组长那一屏
 *
 * 跑的是要部署上去的那份源码，supabase-js 换成假的（tests/edge-fakes），
 * 三个数据库函数用 salesRpcs 那份照 036 写的假身。时间用假时钟拨。
 * 名字和号码都是编的。
 * ------------------------------------------------------------------ */

const KEY = 'k'.repeat(40)
const ENV = { SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_ROLE_KEY: 'svc', SALES_KEY: KEY }
installDeno(ENV)

const SALES = '../../supabase/functions/sales/index.ts'

type Row = Record<string, unknown>

const LEADER = '00000000-0000-4000-8000-00000000000a'
const BOB = '00000000-0000-4000-8000-00000000000b'
const CAROL = '00000000-0000-4000-8000-00000000000c'
const DAVE = '00000000-0000-4000-8000-00000000000d'
const OFFICE_A = 'office-a'
const OFFICE_B = 'office-b'

/** 2026-12-02 10:00 马来西亚时间 */
const T0 = Date.UTC(2026, 11, 2, 2, 0)
const MIN = 60_000

async function call(token: string | null, body: Row) {
  const h: Handler = await load(SALES)
  return hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await h(new Request('http://fake/sales', { method: 'POST', headers, body: JSON.stringify(body) }))
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })
}

const as = (who: 'leader' | 'bob' | 'carol' | 'dave') => (body: Row) => call(`tok-${who}`, body)
const leader = as('leader')
const bob = as('bob')
const carol = as('carol')
const dave = as('dave')

const tick = (ms: number) => vi.setSystemTime(Date.now() + ms)
const leads = () => fake.db.sales_leads ?? []
const lead = (id: string) => leads().find((l) => l.id === id)!
const events = (kind?: string) => (fake.db.sales_events ?? []).filter((e) => !kind || e.kind === kind)

/** 组长发码，agent 用码加入 */
async function joinA(who: (b: Row) => ReturnType<typeof call>, name: string, office = OFFICE_A) {
  const lead_ = office === OFFICE_A ? leader : dave
  const c = await lead_({ action: 'code' })
  expect(c.status).toBe(200)
  const r = await who({ action: 'join', code: c.body!.code, displayName: name })
  expect(r.status).toBe(200)
  expect(r.body!.officeId).toBe(office)
}

let phoneN = 0
/** 组长手动加一条线索，返回 id */
async function addLead(project = 'Sky Villa') {
  phoneN += 1
  const phone = `012-${String(3000000 + phoneN)}`
  const r = await leader({ action: 'add', name: `Buyer ${phoneN}`, phone, project })
  expect(r.status).toBe(200)
  return r.body!.id as string
}

const room = (who: (b: Row) => ReturnType<typeof call>, active = true, officeId = OFFICE_A) =>
  who({ action: 'room', officeId, active })

beforeEach(() => {
  installDeno(ENV)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  phoneN = 0
  fake.maxRows = null
  fake.updateError = null
  fake.onUpdate = null
  fake.tokens = { 'tok-leader': LEADER, 'tok-bob': BOB, 'tok-carol': CAROL, 'tok-dave': DAVE }
  fake.views = {}
  fake.db = {
    wallet_config: [{ key: 'start_at', value: null }],
    offices: [
      { id: OFFICE_A, owner_uid: LEADER, key_hash: 'x', name: 'Team A', scene_state: { busy: true } },
      { id: OFFICE_B, owner_uid: DAVE, key_hash: 'y', name: '', scene_state: null },
    ],
    office_members: [],
    office_join_codes: [],
    sales_seats: [],
    sales_leads: [],
    sales_events: [],
    sales_attendance: [],
    sales_phone_views: [],
  }
  fake.rpcs = { ...salesRpcs }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('seal', () => {
  it('round-trips and hashes phone variants the same', async () => {
    const s = await seal('0123456789', KEY)
    expect(s).toMatch(/^[\w-]+\.[\w-]+$/)
    expect(s).not.toContain('0123456789')
    expect(await unseal(s, KEY)).toBe('0123456789')
    expect(await seal('0123456789', KEY)).not.toBe(s)
    const a = await phoneHash(OFFICE_A, '+60 12-345 6789', KEY)
    expect(a).toBe(await phoneHash(OFFICE_A, '0123456789', KEY))
    expect(a).not.toBe(await phoneHash(OFFICE_B, '0123456789', KEY))
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('join and leave', () => {
  it('a good code makes a member; a bad code is 404; no name is 400', async () => {
    const c = await leader({ action: 'code' })
    expect(c.body!.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
    expect(JSON.stringify(fake.db.office_join_codes)).not.toContain(c.body!.code as string)

    expect((await bob({ action: 'join', code: 'ZZZZZZZZ', displayName: 'Bob' })).body).toEqual({ error: 'bad-code' })
    expect((await bob({ action: 'join', code: 'ZZZZZZZZ', displayName: 'Bob' })).status).toBe(404)
    expect((await bob({ action: 'join', code: c.body!.code, displayName: '  ' })).status).toBe(400)

    const j = await bob({ action: 'join', code: String(c.body!.code).toLowerCase(), displayName: 'Bob' })
    expect(j.body).toEqual({ officeId: OFFICE_A })
    const o = await bob({ action: 'offices' })
    expect(o.body).toEqual({ offices: [{ id: OFFICE_A, name: 'Team A', role: 'agent' }] })

    /* 组长自己的办公室排第一 */
    await joinA(leader, 'Lead', OFFICE_B)
    const lo = await leader({ action: 'offices' })
    expect(lo.body!.offices).toEqual([
      { id: OFFICE_A, name: 'Team A', role: 'leader' },
      { id: OFFICE_B, name: '', role: 'agent' },
    ])

    /* 换码之后旧码没用 */
    await leader({ action: 'code' })
    expect((await carol({ action: 'join', code: c.body!.code, displayName: 'Carol' })).status).toBe(404)
  })

  it('remove: the next room is 403 and their leads are back in the pool', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead()
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    expect((await bob({ action: 'claim', leadId: id })).body).toEqual({ ok: true })

    const rm = await leader({ action: 'remove', uid: BOB })
    expect(rm.body).toEqual({ ok: true, code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/) })
    const r = await room(bob)
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'not-member' })
    expect(lead(id)).toMatchObject({ state: 'pool', holder: null, alerted_at: null })
    expect(events('removed_member')).toHaveLength(1)
    expect(fake.db.sales_seats).toHaveLength(0)
    expect(fake.db.sales_attendance[0].reason).toBe('removed')
    expect((await bob({ action: 'offices' })).body).toEqual({ offices: [] })

    /* 移出顺手换了 code：旧码进不来，新码可以 */
    const old = await leader({ action: 'code' })
    expect(old.status).toBe(200)
    await leader({ action: 'remove', uid: BOB })
    expect((await bob({ action: 'join', code: old.body!.code, displayName: 'Bob' })).status).toBe(404)

    /* 重新加入：removed_at 清掉 */
    await joinA(bob, 'Bob again')
    expect(fake.db.office_members).toHaveLength(1)
    expect(fake.db.office_members[0]).toMatchObject({ removed_at: null, display_name: 'Bob again' })
    expect((await room(bob)).status).toBe(200)
  })

  it('a stranger gets 403 not-member; no token is 401', async () => {
    expect((await room(carol)).body).toEqual({ error: 'not-member' })
    expect((await carol({ action: 'sit', officeId: OFFICE_A, seat: 1 })).status).toBe(403)
    expect((await call(null, { action: 'offices' })).status).toBe(401)
    expect((await bob({ action: 'nope' })).status).toBe(400)
  })
})

describe('seats', () => {
  it('two people on seat 1: the second is 409 taken; sitting again is ok without churn', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    expect((await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })).body).toEqual({ ok: true })
    const c = await carol({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    expect(c.status).toBe(409)
    expect(c.body).toEqual({ error: 'taken' })
    expect((await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })).body).toEqual({ ok: true })
    expect(fake.db.sales_attendance).toHaveLength(1)
    for (const seat of [0, 7, 1.5, '1']) {
      expect((await carol({ action: 'sit', officeId: OFFICE_A, seat })).status).toBe(400)
    }

    const r = await room(carol)
    expect(r.body!.seats).toHaveLength(6)
    expect((r.body!.seats as Row[])[0]).toEqual({ seat: 1, name: 'Bob', me: false })
    expect((r.body!.seats as Row[])[1]).toEqual({ seat: 2, name: null, me: false })
    expect(r.body!.mySeat).toBeNull()
    expect(r.body!.scene).toEqual({ busy: true })
  })

  it('sitting in office B frees the seat in A', async () => {
    await joinA(bob, 'Bob')
    await joinA(bob, 'Bob', OFFICE_B)
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 3 })
    expect((await bob({ action: 'sit', officeId: OFFICE_B, seat: 3 })).body).toEqual({ ok: true })
    expect(fake.db.sales_seats).toEqual([expect.objectContaining({ office_id: OFFICE_B, seat: 3, uid: BOB })])
    expect(fake.db.sales_attendance[0]).toMatchObject({ office_id: OFFICE_A, reason: 'moved' })
    expect((await room(bob)).body!.mySeat).toBeNull()
    expect((await room(bob, true, OFFICE_B)).body!.mySeat).toBe(3)
  })

  it('16 min after the last active:true the seat is freed and attendance closed idle', async () => {
    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    for (let i = 0; i < 14; i++) {
      tick(MIN)
      expect((await room(bob, false)).body!.mySeat).toBe(1)
    }
    tick(MIN)
    await room(bob, false)
    tick(MIN)
    const r = await room(bob, false)
    expect(r.body!.mySeat).toBeNull()
    expect(fake.db.sales_seats).toHaveLength(0)
    expect(fake.db.sales_attendance[0]).toMatchObject({ reason: 'idle' })
    expect(fake.db.sales_attendance[0].stood_at).not.toBeNull()
  })

  it('no heartbeat for 2 min → offline', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    tick(3 * MIN)
    await room(carol)
    expect(fake.db.sales_seats).toHaveLength(0)
    expect(fake.db.sales_attendance[0]).toMatchObject({ reason: 'offline' })
  })
})

describe('names and phones', () => {
  it('only a seated holder sees the phone; each reveal is logged; stand hides it', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead()
    expect(JSON.stringify(lead(id))).not.toContain('3000001')

    let r = await room(bob)
    expect(r.body!.pool).toEqual([])

    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    for (let i = 0; i < 5; i++) {
      tick(MIN)
      r = await room(bob)
    }
    expect(r.body!.pool).toEqual([{ id, project: 'Sky Villa', ageMin: 5 }])
    expect(JSON.stringify(r.body)).not.toContain('Buyer 1')

    await bob({ action: 'claim', leadId: id })
    r = await room(bob)
    expect(r.body!.mine).toEqual([
      { id, project: 'Sky Villa', result: null, followOn: null, apptAt: null, name: 'Buyer 1', phone: '0123000001' },
    ])
    expect(fake.db.sales_phone_views).toHaveLength(1)
    expect(fake.db.sales_phone_views[0]).toMatchObject({ office_id: OFFICE_A, lead_id: id, uid: BOB })
    /* 每 10 秒轮询一次：同一小时里不再记 */
    await room(bob)
    expect(fake.db.sales_phone_views).toHaveLength(1)
    fake.db.sales_phone_views[0].at = new Date(Date.now() - 61 * MIN).toISOString()
    await room(bob)
    expect(fake.db.sales_phone_views).toHaveLength(2)

    expect((await bob({ action: 'stand' })).body).toEqual({ ok: true })
    r = await room(bob)
    expect(r.body!.mine).toEqual([{ id, project: 'Sky Villa', result: null, followOn: null, apptAt: null }])
    expect(r.body!.pool).toEqual([])
    expect(fake.db.sales_phone_views).toHaveLength(2)
  })
})

describe('call: tapping the number keeps the seat while the app is in the background', () => {
  /* someone else polling is what runs the sweep while Bob is away */
  async function bobOnCallFor(min: number) {
    for (let i = 0; i < min; i++) {
      tick(MIN)
      await room(carol, false)
    }
  }

  it('a 30-minute call with no heartbeat: Bob is still seated and still sees the number', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    const id = await addLead()
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    await bob({ action: 'claim', leadId: id })

    const c = await bob({ action: 'call', officeId: OFFICE_A, leadId: id })
    expect(c.status).toBe(200)
    expect(c.body!.callUntil).toBe(Date.now() + 45 * MIN)

    await bobOnCallFor(30)
    const back = await room(bob)
    expect(back.body!.mySeat).toBe(1)
    expect((back.body!.mine as Row[])[0].phone).toBeTruthy()
    /* touching the screen (active) clears the hold: normal rules again */
    expect(fake.db.sales_seats.find((s) => s.uid === BOB)!.call_until).toBeNull()
  })

  it('never came back: the seat is kept 45 min, then freed as offline', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    const id = await addLead()
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    await bob({ action: 'claim', leadId: id })
    await bob({ action: 'call', officeId: OFFICE_A, leadId: id })

    await bobOnCallFor(44)
    expect(fake.db.sales_seats.some((s) => s.uid === BOB)).toBe(true)
    await bobOnCallFor(2)
    expect(fake.db.sales_seats.some((s) => s.uid === BOB)).toBe(false)
    /* the lead stays his: he can still record the result without a seat */
    expect(lead(id)).toMatchObject({ state: 'held', holder: BOB })
    expect((await bob({ action: 'result', leadId: id, result: 'appt', apptAt: Date.now() + 86400_000 })).status).toBe(200)
  })

  it('without call, the same quiet spell frees the seat after 2 min (unchanged)', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    await bobOnCallFor(2)
    expect(fake.db.sales_seats.some((s) => s.uid === BOB)).toBe(false)
  })

  it('only a seated holder of that lead can call', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    const id = await addLead()
    expect((await bob({ action: 'call', officeId: OFFICE_A, leadId: id })).body).toEqual({ error: 'not-seated' })
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    expect((await bob({ action: 'call', officeId: OFFICE_A, leadId: id })).body).toEqual({ error: 'not-holder' })
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    await carol({ action: 'claim', leadId: id })
    expect((await bob({ action: 'call', officeId: OFFICE_A, leadId: id })).body).toEqual({ error: 'not-holder' })
  })
})

describe('withRoom: an action brings back the fresh room in the same call', () => {
  it('sit / claim / result / release / stand each return { ok, room } equal to a room call', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead('Sky Villa')
    const w = { withRoom: true, officeId: OFFICE_A }

    const sat = await bob({ action: 'sit', officeId: OFFICE_A, seat: 2, withRoom: true })
    expect(sat.status).toBe(200)
    expect(sat.body!.ok).toBe(true)
    expect((sat.body!.room as Row).mySeat).toBe(2)
    expect(((sat.body!.room as Row).pool as Row[]).map((p) => p.id)).toEqual([id])

    const got = await bob({ action: 'claim', leadId: id, ...w })
    expect(got.body!.ok).toBe(true)
    const r1 = got.body!.room as Row
    expect((r1.pool as Row[]).length).toBe(0)
    expect((r1.mine as Row[]).map((m) => m.id)).toEqual([id])
    expect((r1.mine as Row[])[0].phone).toBeTruthy()
    /* the bundled room is the same as asking for one */
    expect(r1).toEqual((await room(bob)).body)

    const res = await bob({ action: 'result', leadId: id, result: 'npu', ...w })
    expect(((res.body!.room as Row).mine as Row[])[0].result).toBe('npu')

    const back = await bob({ action: 'release', leadId: id, ...w })
    expect(((back.body!.room as Row).pool as Row[]).map((p) => p.id)).toEqual([id])

    const up = await bob({ action: 'stand', ...w })
    expect((up.body!.room as Row).mySeat).toBeNull()
  })

  it('counts as active (the seat is not freed as idle right after a tap)', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead()
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    /* heartbeats keep coming (polls with active: false), so only the 15-min idle rule matters */
    const idleFor = async (min: number) => {
      for (let i = 0; i < min; i++) {
        tick(MIN)
        await room(bob, false)
      }
    }
    await idleFor(14)
    await bob({ action: 'claim', leadId: id, withRoom: true, officeId: OFFICE_A })
    await idleFor(14)
    /* 28 min after sitting, but only 14 since the tap */
    expect((await room(bob, false)).body!.mySeat).toBe(1)
    await idleFor(2)
    expect((await room(bob, false)).body!.mySeat).toBeNull()
  })

  it('a failed action returns only the error, no room; without withRoom nothing changes', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead()
    const r = await bob({ action: 'claim', leadId: id, withRoom: true, officeId: OFFICE_A })
    expect(r.status).toBe(403)
    expect(r.body).toEqual({ error: 'not-seated' })
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    expect((await bob({ action: 'claim', leadId: id })).body).toEqual({ ok: true })
    /* room is never bundled for leader or read-only actions */
    expect((await bob({ action: 'offices', withRoom: true, officeId: OFFICE_A })).body).not.toHaveProperty('room')
  })
})

describe('claim', () => {
  it('must be seated; the 6th claim is full; an assigned lead does not count', async () => {
    await joinA(bob, 'Bob')
    const ids: string[] = []
    for (let i = 0; i < 7; i++) ids.push(await addLead())

    expect((await bob({ action: 'claim', leadId: ids[0] })).body).toEqual({ error: 'not-seated' })
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })

    expect((await leader({ action: 'assign', leadId: ids[0], uid: BOB })).body).toEqual({ ok: true })
    expect(lead(ids[0])).toMatchObject({ state: 'held', holder: BOB, assigned: true })
    expect(events('assign')).toHaveLength(1)

    for (let i = 1; i <= 5; i++) {
      expect((await bob({ action: 'claim', leadId: ids[i] })).body).toEqual({ ok: true })
    }
    const sixth = await bob({ action: 'claim', leadId: ids[6] })
    expect(sixth.status).toBe(409)
    expect(sixth.body).toEqual({ error: 'full' })

    const again = await bob({ action: 'claim', leadId: ids[1] })
    expect(again.status).toBe(409)
    expect(again.body).toEqual({ error: 'full' })

    expect((await bob({ action: 'claim', leadId: 'not-a-uuid' })).status).toBe(400)
  })

  it('someone else holds it → taken', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    const id = await addLead()
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    await bob({ action: 'claim', leadId: id })
    const c = await carol({ action: 'claim', leadId: id })
    expect(c.status).toBe(409)
    expect(c.body).toEqual({ error: 'taken' })
  })

  it('assign: the target must be a member or the leader; a non-leader cannot', async () => {
    await joinA(bob, 'Bob')
    const id = await addLead()
    expect((await leader({ action: 'assign', leadId: id, uid: CAROL })).status).toBe(400)
    expect((await bob({ action: 'assign', leadId: id, uid: BOB })).body).toEqual({ error: 'not-leader' })
    expect((await leader({ action: 'assign', leadId: id, uid: LEADER })).body).toEqual({ ok: true })
  })
})

describe('results', () => {
  async function seated() {
    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
  }
  const claim = async (id: string) => expect((await bob({ action: 'claim', leadId: id })).body).toEqual({ ok: true })
  const result = (leadId: string, r: string, extra: Row = {}) => bob({ action: 'result', leadId, result: r, ...extra })

  it('npu goes back to the pool after 45 min; an unanswered claim after 2 h', async () => {
    await seated()
    const a = await addLead()
    const b = await addLead()
    await claim(a)
    await claim(b)
    expect((await result(a, 'npu')).body).toEqual({ ok: true })
    expect(lead(a)).toMatchObject({ state: 'held', result: 'npu' })
    expect(events('result')[0]).toMatchObject({ lead_id: a, uid: BOB, result: 'npu', note: null })

    tick(46 * MIN)
    await room(bob)
    expect(lead(a)).toMatchObject({ state: 'pool', holder: null, result: null, alerted_at: null })
    expect(events('expired_npu')).toHaveLength(1)
    expect(lead(b).state).toBe('held')

    tick(75 * MIN)
    await room(bob)
    expect(lead(b).state).toBe('pool')
    expect(events('expired_claim')).toHaveLength(1)
    await room(bob)
    expect(events('expired_claim')).toHaveLength(1)
  })

  it('followup / appt make reminders; others needs a note, kept in the event', async () => {
    await seated()
    const f = await addLead()
    const p = await addLead()
    const o = await addLead()
    await claim(f)
    await claim(p)
    await claim(o)

    expect((await result(f, 'followup', { followOn: '2026-12-30' })).body).toEqual({ error: 'date-too-far' })
    expect((await result(f, 'followup', { followOn: 'tomorrow' })).status).toBe(400)
    expect((await result(f, 'followup', { followOn: mytDate(Date.now()) })).body).toEqual({ ok: true })
    expect((await result(p, 'appt', { apptAt: Date.now() - MIN })).status).toBe(400)
    const at = Date.now() + 3 * 3600_000
    expect((await result(p, 'appt', { apptAt: at })).body).toEqual({ ok: true })
    expect((await result(o, 'others')).body).toEqual({ error: 'need-note' })
    expect((await result(o, 'others', { note: 'x'.repeat(501) })).status).toBe(400)
    expect((await result(o, 'others', { note: 'Wants a corner unit' })).body).toEqual({ ok: true })
    expect((await result(o, 'maybe')).body).toEqual({ error: 'bad-result' })
    expect(events('result').find((e) => e.lead_id === o)!.note).toBe('Wants a corner unit')

    const r = await room(bob)
    expect(r.body!.reminders).toEqual(
      expect.arrayContaining([
        { leadId: f, kind: 'followup', at: mytDate(Date.now()) },
        { leadId: p, kind: 'appt', at },
      ]),
    )
    expect(r.body!.reminders).toHaveLength(2)
    expect((r.body!.mine as Row[]).find((m) => m.id === p)).toMatchObject({ result: 'appt', apptAt: at })
  })

  it('not interested twice → bin; leader restore → pool with count 0', async () => {
    await seated()
    const id = await addLead()
    await claim(id)
    expect((await result(id, 'not_interested')).body).toEqual({ ok: true })
    expect(lead(id)).toMatchObject({ state: 'pool', not_interested: 1, holder: null, alerted_at: null })
    expect((await result(id, 'npu')).status).toBe(403)

    await claim(id)
    await result(id, 'not_interested')
    expect(lead(id)).toMatchObject({ state: 'bin', not_interested: 2 })
    expect(events('bin')).toHaveLength(1)
    expect((await room(bob)).body!.pool).toEqual([])

    expect((await bob({ action: 'restore', leadId: id })).status).toBe(403)
    expect((await leader({ action: 'restore', leadId: id })).body).toEqual({ ok: true })
    expect(lead(id)).toMatchObject({ state: 'pool', not_interested: 0, alerted_at: null })
    expect(events('restore')).toHaveLength(1)
    expect((await leader({ action: 'restore', leadId: id })).status).toBe(409)
  })

  it('release: the holder or the leader, not someone else', async () => {
    await seated()
    await joinA(carol, 'Carol')
    const id = await addLead()
    await claim(id)
    expect((await carol({ action: 'release', leadId: id })).status).toBe(403)
    expect((await bob({ action: 'release', leadId: id })).body).toEqual({ ok: true })
    expect(lead(id)).toMatchObject({ state: 'pool', holder: null })
    await claim(id)
    expect((await leader({ action: 'release', leadId: id })).body).toEqual({ ok: true })
    expect(events('release')).toHaveLength(2)
  })

  it('an agent never sees events or another agent’s held leads', async () => {
    await seated()
    await joinA(carol, 'Carol')
    await carol({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    const mine = await addLead()
    const hers = await addLead()
    await claim(mine)
    await carol({ action: 'claim', leadId: hers })
    const r = await room(bob)
    expect(Object.keys(r.body!).sort()).toEqual(['legacyFull', 'mine', 'mySeat', 'pool', 'reminders', 'scene', 'seats'])
    const text = JSON.stringify(r.body)
    expect(text).not.toContain(hers)
    expect(text).not.toContain('Buyer 2')
    expect(text).not.toContain('0123000002')
    expect((await bob({ action: 'result', leadId: hers, result: 'npu' })).status).toBe(403)
  })
})

describe('leader', () => {
  it('a non-leader gets 403; the leader sees names, phones, holders, members and views', async () => {
    await joinA(bob, 'Bob')
    const r0 = await bob({ action: 'leader', officeId: OFFICE_A })
    expect(r0.status).toBe(403)
    expect(r0.body).toEqual({ error: 'not-leader' })
    expect((await dave({ action: 'leader', officeId: OFFICE_A })).status).toBe(403)

    const id = await addLead('Park One')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 4 })
    await bob({ action: 'claim', leadId: id })
    await room(bob)

    const r = await leader({ action: 'leader', officeId: OFFICE_A })
    expect(r.status).toBe(200)
    expect(r.body!.code).toBeNull()
    expect(r.body!.leads).toEqual([
      expect.objectContaining({
        id,
        name: 'Buyer 1',
        phone: '0123000001',
        project: 'Park One',
        holderName: 'Bob',
        state: 'held',
        result: null,
        notInterested: 0,
      }),
    ])
    expect(r.body!.members).toEqual([{ uid: BOB, name: 'Bob', removed: false }])
    expect(r.body!.views).toEqual([{ leadId: id, name: 'Bob', at: expect.any(Number) }])
    expect((r.body!.seats as Row[])[3]).toMatchObject({ seat: 4, name: 'Bob' })
  })

  it('add: a known phone is 409, a short phone 400', async () => {
    await addLead()
    expect((await leader({ action: 'add', name: 'X', phone: '+60 12-300 0001', project: '' })).status).toBe(409)
    expect((await leader({ action: 'add', name: 'X', phone: '123', project: '' })).body).toEqual({
      error: 'bad-phone',
    })
    expect((await leader({ action: 'add', name: 'X', phone: '', project: '' })).status).toBe(400)
    expect((await bob({ action: 'add', name: 'X', phone: '0129999999', project: '' })).status).toBe(403)
    expect(events('add')).toHaveLength(1)
  })
})

describe('the leader never sits or claims', () => {
  it('sit and claim are 403 leader-no-seat', async () => {
    const id = await addLead()
    const s = await leader({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    expect(s.status).toBe(403)
    expect(s.body).toEqual({ error: 'leader-no-seat' })
    expect(fake.db.sales_seats).toHaveLength(0)
    const c = await leader({ action: 'claim', leadId: id })
    expect(c.status).toBe(403)
    expect(c.body).toEqual({ error: 'leader-no-seat' })
    expect(lead(id).state).toBe('pool')
  })
})

describe('sweep races', () => {
  it('a sweep whose read is stale does not undo a fresh FOLLOWUP', async () => {
    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    const id = await addLead()
    await bob({ action: 'claim', leadId: id })
    await bob({ action: 'result', leadId: id, result: 'followup', followOn: mytDate(Date.now()) })
    tick(4 * 86400_000 + MIN)

    /* 扫的那一下读完之后、写之前，持有人又报了一次 FOLLOWUP */
    let renewed = false
    fake.onUpdate = (table) => {
      if (table !== 'sales_leads' || renewed) return
      renewed = true
      Object.assign(lead(id), { result_at: new Date(Date.now()).toISOString(), follow_on: mytDate(Date.now()) })
    }
    await leader({ action: 'leader', officeId: OFFICE_A })
    expect(renewed).toBe(true)
    expect(lead(id)).toMatchObject({ state: 'held', holder: BOB, result: 'followup' })
    expect(events('expired_followup')).toHaveLength(0)

    /* 没人插队的话照样放回池 */
    fake.onUpdate = null
    tick(4 * 86400_000 + MIN)
    await leader({ action: 'leader', officeId: OFFICE_A })
    expect(lead(id)).toMatchObject({ state: 'pool', holder: null })
    expect(events('expired_followup')).toHaveLength(1)
  })
})


describe('final fix wave', () => {
  it('an unseated holder can record a result and release; a non-holder cannot; no phone while unseated', async () => {
    await joinA(bob, 'Bob')
    await joinA(carol, 'Carol')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    const a = await addLead()
    const b = await addLead()
    await bob({ action: 'claim', leadId: a })
    await bob({ action: 'claim', leadId: b })
    await bob({ action: 'stand' })

    const r = await room(bob)
    expect(r.body!.mySeat).toBeNull()
    expect((r.body!.mine as Row[]).map((m) => m.id).sort()).toEqual([a, b].sort())
    expect(JSON.stringify(r.body)).not.toContain('0123000001')
    expect(JSON.stringify(r.body)).not.toContain('Buyer 1')

    expect((await bob({ action: 'result', leadId: a, result: 'npu' })).body).toEqual({ ok: true })
    expect(lead(a)).toMatchObject({ result: 'npu', holder: BOB })
    const no = await carol({ action: 'result', leadId: b, result: 'npu' })
    expect(no.status).toBe(403)
    expect(no.body).toEqual({ error: 'not-holder' })
    expect((await bob({ action: 'release', leadId: b })).body).toEqual({ ok: true })
    expect(lead(b).state).toBe('pool')
  })

  it('the leader can record on a lead assigned to himself without a seat', async () => {
    const id = await addLead()
    expect((await leader({ action: 'assign', leadId: id, uid: LEADER })).body).toEqual({ ok: true })
    expect((await leader({ action: 'result', leadId: id, result: 'others', note: 'Call next week' })).body).toEqual({ ok: true })
    expect(lead(id)).toMatchObject({ result: 'others', holder: LEADER })
  })

  it('the leader’s own leads are not expired by the 2-h claim timer; NPU still is', async () => {
    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    const mine = await addLead()
    const npu = await addLead()
    const agents = await addLead()
    await leader({ action: 'assign', leadId: mine, uid: LEADER })
    await leader({ action: 'assign', leadId: npu, uid: LEADER })
    await leader({ action: 'assign', leadId: agents, uid: BOB })
    await leader({ action: 'result', leadId: npu, result: 'npu' })
    tick(3 * 3600_000)
    await leader({ action: 'leader', officeId: OFFICE_A })
    expect(lead(mine)).toMatchObject({ state: 'held', holder: LEADER })
    expect(lead(npu)).toMatchObject({ state: 'pool', holder: null })
    expect(lead(agents)).toMatchObject({ state: 'pool', holder: null })
  })

  it('pool age counts from the last time the lead entered the pool', async () => {
    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 1 })
    const id = await addLead()
    lead(id).received_at = new Date(Date.now() - 3 * 86400_000).toISOString()
    await bob({ action: 'claim', leadId: id })
    tick(MIN)
    await room(bob)
    await bob({ action: 'release', leadId: id })
    tick(MIN)
    const r = await room(bob)
    expect(r.body!.pool).toEqual([{ id, project: 'Sky Villa', ageMin: 1 }])
  })

  it('room and leader return legacyFull; leader counts today’s takes and results per seated agent', async () => {
    expect((await room(leader)).body!.legacyFull).toBe(false)
    fake.db.offices[0].legacy_full = true
    expect((await room(leader)).body!.legacyFull).toBe(true)

    await joinA(bob, 'Bob')
    await bob({ action: 'sit', officeId: OFFICE_A, seat: 2 })
    const ids = [await addLead(), await addLead(), await addLead()]
    await bob({ action: 'claim', leadId: ids[0] })
    await bob({ action: 'claim', leadId: ids[1] })
    await leader({ action: 'assign', leadId: ids[2], uid: BOB })
    await bob({ action: 'result', leadId: ids[0], result: 'npu' })
    /* 昨天的不算 */
    fake.db.sales_events.push({ office_id: OFFICE_A, lead_id: ids[0], uid: BOB, kind: 'result', at: new Date(T0 - 86400_000).toISOString() })

    const r = await leader({ action: 'leader', officeId: OFFICE_A })
    expect(r.body!.counts).toEqual({ [BOB]: { took: 3, logged: 1 } })
    expect(r.body!.legacyFull).toBe(true)
    expect(r.body!.scene).toEqual({ busy: true })
  })

  it('leader view reads past 1000 rows and only shows the newest bin leads', async () => {
    fake.maxRows = 1000
    const sealed = await seal('Someone', KEY)
    const phone = await seal('0120000000', KEY)
    for (let i = 0; i < 1100; i++) {
      leads().push({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        office_id: OFFICE_A,
        phone_hash: `h${i}`,
        name_enc: sealed,
        phone_enc: phone,
        project: 'P',
        received_at: new Date(T0 - i * MIN).toISOString(),
        state: i < 300 ? 'bin' : 'pool',
        holder: null,
        assigned: false,
        result: null,
        claimed_at: null,
        result_at: null,
        follow_on: null,
        appt_at: null,
        not_interested: i < 300 ? 2 : 0,
        last_touch: new Date(T0 - i * MIN).toISOString(),
        purged: false,
      })
    }
    const r = await leader({ action: 'leader', officeId: OFFICE_A })
    const out = r.body!.leads as Row[]
    expect(out.filter((l) => l.state === 'pool')).toHaveLength(800)
    const bin = out.filter((l) => l.state === 'bin')
    expect(bin).toHaveLength(200)
    /* 最近动过的 200 条：i = 0..199 */
    expect(bin.some((l) => l.id === '00000000-0000-4000-8000-000000000250')).toBe(false)
    expect(bin.some((l) => l.id === '00000000-0000-4000-8000-000000000199')).toBe(true)
  })
})

describe('without SALES_KEY', () => {
  it('every call is 500 server', async () => {
    installDeno({ SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_ROLE_KEY: 'svc' })
    const r = await bob({ action: 'offices' })
    expect(r.status).toBe(500)
    expect(r.body).toEqual({ error: 'server' })
  })
})
