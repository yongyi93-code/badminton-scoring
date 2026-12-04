import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, salesRpcs } from './edge-fakes/supabase'
import { hush, installDeno, load, type Handler } from './edge-fakes/deno'
import { hashKey } from '../supabase/functions/_shared/office'
import { seal } from '../supabase/functions/_shared/seal'

/* ------------------------------------------------------------------ *
 * sales-office：组长电脑调的那个函数（push 线索 / tick 定时扫 / export 给表格）
 *
 * 跑的是要部署上去的那份源码，supabase-js 和 web-push 换成假的。
 * 名字和号码都是编的。
 * ------------------------------------------------------------------ */

const KEY = 'k'.repeat(40)
const ENV = {
  SUPABASE_URL: 'http://fake',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  SALES_KEY: KEY,
  VAPID_PUBLIC_KEY: 'pub',
  VAPID_PRIVATE_KEY: 'priv',
}
installDeno(ENV)

const FN = '../../supabase/functions/sales-office/index.ts'
const OFFICE = 'office-a'
const LEADER = '00000000-0000-4000-8000-00000000000a'
const BOB = '00000000-0000-4000-8000-00000000000b'
/** 2026-12-02 10:00 马来西亚时间 */
const T0 = Date.UTC(2026, 11, 2, 2, 0)
const MIN = 60_000
const DAY = 86400_000

type Row = Record<string, unknown>

async function call(body: Row, key: string | null = 'office-key') {
  const h: Handler = await load(FN)
  return hush(async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (key !== null) headers.set('x-office-key', key)
    const res = await h(new Request('http://fake/f', { method: 'POST', headers, body: JSON.stringify(body) }))
    return { status: res.status, body: (await res.json().catch(() => null)) as Row | null }
  })
}

const push = (leads: unknown) => call({ action: 'push', leads })
const tick = (extra: Row = {}) => call({ action: 'tick', ...extra })
const exportAll = () => call({ action: 'export' })
const leads = () => fake.db.sales_leads ?? []
const iso = (t: number) => new Date(t).toISOString()

const mk = (i: number, over: Row = {}) => ({
  key: `k${i}`,
  name: `Buyer ${i}`,
  phone: `012-${String(3000000 + i)}`,
  project: 'Sky Villa',
  at: iso(T0),
  ...over,
})

/** 直接摆一条池里的线索 */
async function seedLead(id: string, over: Row = {}) {
  leads().push({
    id,
    office_id: OFFICE,
    source: 'sheet',
    source_key: id,
    phone_hash: id,
    name_enc: await seal('Seed Name', KEY),
    phone_enc: await seal('0123000111', KEY),
    project: 'Sky Villa',
    received_at: iso(T0),
    state: 'pool',
    holder: null,
    assigned: false,
    result: null,
    claimed_at: null,
    result_at: null,
    follow_on: null,
    appt_at: null,
    not_interested: 0,
    last_touch: iso(T0),
    alerted_at: null,
    purged: false,
    ...over,
  })
}

beforeEach(async () => {
  installDeno(ENV)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  fake.pushed = []
  fake.maxRows = null
  fake.onUpdate = null
  fake.inSizes = []
  fake.rpcs = { ...salesRpcs }
  fake.views = {}
  fake.db = {
    offices: [
      { id: OFFICE, owner_uid: LEADER, key_hash: await hashKey('office-key'), name: '', scene_state: null, legacy_full: false },
    ],
    office_members: [{ office_id: OFFICE, uid: BOB, display_name: 'Bob', removed_at: null }],
    sales_seats: [],
    sales_leads: [],
    sales_events: [],
    sales_attendance: [],
    push_subscribers: [],
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('auth', () => {
  it('a bad or missing key is 401 and writes nothing', async () => {
    expect((await call({ action: 'push', leads: [mk(1)] }, 'nope')).status).toBe(401)
    expect((await call({ action: 'tick' }, null)).status).toBe(401)
    expect(leads()).toHaveLength(0)
  })
})

describe('push', () => {
  it('the same key twice adds one; stored sealed in the pool', async () => {
    const a = await push([mk(1)])
    expect(a.body).toEqual({ added: 1, known: 0, bad: 0 })
    const b = await push([mk(1)])
    expect(b.body).toEqual({ added: 0, known: 1, bad: 0 })
    expect(leads()).toHaveLength(1)
    const l = leads()[0]
    expect(JSON.stringify(l)).not.toContain('Buyer 1')
    expect(JSON.stringify(l)).not.toContain('3000001')
    expect(l).toMatchObject({
      office_id: OFFICE,
      state: 'pool',
      source: 'sheet',
      source_key: 'k1',
      received_at: iso(T0),
      last_touch: iso(T0),
      purged: false,
    })
  })

  it('the same phone under a new key and another format is known', async () => {
    await push([mk(1, { phone: '012-345 6789' })])
    const r = await push([mk(2, { phone: '+60 12 345 6789' })])
    expect(r.body).toEqual({ added: 0, known: 1, bad: 0 })
    expect(leads()).toHaveLength(1)
  })

  it('a known phone that is in the bin is left alone', async () => {
    await push([mk(1)])
    Object.assign(leads()[0], { state: 'bin', not_interested: 2 })
    const r = await push([mk(9, { phone: mk(1).phone })])
    expect(r.body).toEqual({ added: 0, known: 1, bad: 0 })
    expect(leads()[0]).toMatchObject({ state: 'bin', not_interested: 2 })
  })

  it('200 keys push fine with .in() chunks of at most 100; an 81-char key is bad', async () => {
    const many = Array.from({ length: 200 }, (_, i) => mk(i, { key: 'a'.repeat(64) + String(i) }))
    fake.inSizes = []
    expect((await push(many)).body).toEqual({ added: 200, known: 0, bad: 0 })
    expect(Math.max(...fake.inSizes)).toBeLessThanOrEqual(100)
    expect((await push(many)).body).toEqual({ added: 0, known: 200, bad: 0 })
    expect((await push([mk(999, { key: 'b'.repeat(81) })])).body).toEqual({ added: 0, known: 0, bad: 1 })
    expect((await push([mk(998, { key: 'b'.repeat(80) })])).body).toEqual({ added: 1, known: 0, bad: 0 })
  })

  it('bad entries are counted, not thrown', async () => {
    const r = await push([mk(1, { phone: '12345' }), mk(2, { name: 5 }), null, mk(3, { at: 'not a date' }), mk(4)])
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ added: 1, known: 0, bad: 4 })
  })

  it('201 leads is 400; not an array is 400', async () => {
    const many = Array.from({ length: 201 }, (_, i) => mk(i))
    expect((await push(many)).status).toBe(400)
    expect((await push('x')).status).toBe(400)
    expect(leads()).toHaveLength(0)
    expect((await push(many.slice(0, 200))).body).toEqual({ added: 200, known: 0, bad: 0 })
  })
})

describe('tick: alerts', () => {
  it('a lead waiting 31 min is alerted once; 29 min is not', async () => {
    await seedLead('old', { received_at: iso(T0 - 31 * MIN), last_touch: iso(T0 - 31 * MIN) })
    await seedLead('new', { received_at: iso(T0 - 29 * MIN), last_touch: iso(T0 - 29 * MIN) })
    const a = await tick()
    expect(a.status).toBe(200)
    expect(a.body).toEqual({ alerts: [{ leadId: 'old', project: 'Sky Villa', waitedMin: 31 }] })
    expect(leads().find((l) => l.id === 'old')!.alerted_at).not.toBeNull()
    expect(leads().find((l) => l.id === 'new')!.alerted_at).toBeNull()
    expect((await tick()).body).toEqual({ alerts: [] })
    vi.setSystemTime(T0 + 5 * MIN)
    expect((await tick()).body).toEqual({ alerts: [{ leadId: 'new', project: 'Sky Villa', waitedMin: 34 }] })
  })

  it('stores scene and name', async () => {
    const scene = { agents: { a: 'working' } }
    await tick({ scene, name: '  Team A  ' })
    expect(fake.db.offices[0]).toMatchObject({ scene_state: scene, name: 'Team A' })
    expect((await tick({ name: 'x'.repeat(61) })).status).toBe(400)
  })
})

describe('tick: purge', () => {
  it('a lead untouched for 91 days loses name and phone; export is blank', async () => {
    await seedLead('stale', { last_touch: iso(T0 - 91 * DAY) })
    await seedLead('fresh', { last_touch: iso(T0 - 89 * DAY) })
    await tick()
    expect(leads().find((l) => l.id === 'stale')).toMatchObject({ name_enc: null, phone_enc: null, purged: true })
    expect(leads().find((l) => l.id === 'fresh')).toMatchObject({ purged: false })
    const e = await exportAll()
    const out = e.body!.leads as Row[]
    expect(out.find((l) => l.id === 'stale')).toMatchObject({ name: '', phone: '' })
    expect(out.find((l) => l.id === 'fresh')).toMatchObject({ name: 'Seed Name', phone: '0123000111' })
  })
})


describe('tick: purge lets the customer come back', () => {
  it('purge clears the phone hash and the lead’s event notes; the same phone pushed later is a new pool lead', async () => {
    await push([mk(1)])
    const old = leads()[0]
    old.last_touch = iso(T0 - 91 * DAY)
    fake.db.sales_events.push({ office_id: OFFICE, lead_id: old.id, uid: BOB, kind: 'result', result: 'others', note: 'Private note', at: iso(T0 - 91 * DAY) })
    fake.db.sales_events.push({ office_id: OFFICE, lead_id: 'other', uid: BOB, kind: 'result', result: 'others', note: 'Keep me', at: iso(T0) })
    await tick()
    expect(old).toMatchObject({ purged: true, phone_hash: null, phone_enc: null, name_enc: null })
    expect(fake.db.sales_events.find((e) => e.lead_id === old.id)!.note).toBeNull()
    expect(fake.db.sales_events.find((e) => e.lead_id === 'other')!.note).toBe('Keep me')

    const r = await push([mk(1, { key: 'k1-again', at: iso(T0 + DAY) })])
    expect(r.body).toEqual({ added: 1, known: 0, bad: 0 })
    const fresh = leads().find((l) => l.source_key === 'k1-again')!
    expect(fresh).toMatchObject({ state: 'pool', purged: false, pooled_at: iso(T0) })
    expect(fresh.phone_hash).toEqual(expect.any(String))
  })
})

describe('tick: alert clock', () => {
  it('backfilled history is not alerted until 30 min after it was pushed', async () => {
    await push([mk(1, { at: iso(T0 - 2 * DAY) })])
    expect((await tick()).body).toEqual({ alerts: [] })
    vi.setSystemTime(T0 + 29 * MIN)
    expect((await tick()).body).toEqual({ alerts: [] })
    vi.setSystemTime(T0 + 31 * MIN)
    const r = await tick()
    expect((r.body!.alerts as Row[]).map((a) => a.waitedMin)).toEqual([31])
  })

  it('a lead released back to the pool waits 30 min again', async () => {
    await seedLead('r1', {
      received_at: iso(T0 - DAY),
      last_touch: iso(T0 - DAY),
      state: 'held',
      holder: BOB,
      claimed_at: iso(T0 - 3 * 3600_000),
    })
    await tick() /* 持有超过 2 小时没报结果：放回池 */
    expect(leads()[0]).toMatchObject({ state: 'pool', holder: null, last_touch: iso(T0) })
    expect((await tick()).body).toEqual({ alerts: [] })
    vi.setSystemTime(T0 + 31 * MIN)
    expect((await tick()).body).toEqual({ alerts: [{ leadId: 'r1', project: 'Sky Villa', waitedMin: 31 }] })
  })
})

describe('tick: purge details', () => {
  it('a lead touched between the select and the update is not purged', async () => {
    await seedLead('race', { last_touch: iso(T0 - 91 * DAY) })
    fake.onUpdate = (t) => {
      if (t === 'sales_leads') leads()[0].last_touch = iso(T0)
    }
    await tick()
    expect(leads()[0]).toMatchObject({ purged: false, state: 'pool' })
    expect(leads()[0].phone_enc).not.toBeNull()
  })

  it('purged leads go to the bin, held ones too (holder kept for the export)', async () => {
    await seedLead('p', { last_touch: iso(T0 - 91 * DAY) })
    await seedLead('h', { last_touch: iso(T0 - 91 * DAY), state: 'held', holder: BOB, claimed_at: iso(T0 - 91 * DAY), result: 'appt', result_at: iso(T0 - 91 * DAY), appt_at: iso(T0 - 90 * DAY) })
    await tick()
    expect(leads().find((l) => l.id === 'p')).toMatchObject({ purged: true, state: 'bin' })
    expect(leads().find((l) => l.id === 'h')).toMatchObject({ purged: true, state: 'bin', holder: BOB, phone_enc: null })
  })

  it('a lead purged by the old version and stuck in held is moved to the bin (it was eating a slot of the 5)', async () => {
    await seedLead('stuck', { state: 'held', holder: BOB, purged: true, name_enc: null, phone_enc: null, phone_hash: null, claimed_at: iso(T0 - DAY), result: 'appt', result_at: iso(T0 - DAY) })
    await seedLead('live', { state: 'held', holder: BOB, claimed_at: iso(T0 - MIN), result: 'appt', result_at: iso(T0 - MIN) })
    await tick()
    expect(leads().find((l) => l.id === 'stuck')).toMatchObject({ state: 'bin', holder: BOB, purged: true })
    expect(leads().find((l) => l.id === 'live')).toMatchObject({ state: 'held', holder: BOB, purged: false })
  })

  it('250 stale leads are purged with .in() chunks of at most 100', async () => {
    for (let i = 0; i < 250; i++) await seedLead(`s${i}`, { last_touch: iso(T0 - 91 * DAY) })
    fake.inSizes = []
    await tick()
    expect(leads().every((l) => l.purged === true)).toBe(true)
    expect(Math.max(...fake.inSizes)).toBeLessThanOrEqual(100)
    expect(fake.inSizes.length).toBeGreaterThanOrEqual(3)
  })
})

describe('tick: reminders', () => {
  const sub = (uid: string, endpoint: string) =>
    fake.db.push_subscribers.push({ endpoint, p256dh: 'x', auth: 'y', user_id: uid, lang: 'zh' })

  it('one push per lead per day, no name or phone in it', async () => {
    await seedLead('f1', {
      state: 'held',
      holder: BOB,
      claimed_at: iso(T0 - 10 * MIN),
      result: 'followup',
      result_at: iso(T0 - 10 * MIN),
      follow_on: '2026-12-02',
    })
    sub(BOB, 'ep-bob')
    await tick()
    expect(fake.pushed).toHaveLength(1)
    expect(fake.pushed[0].endpoint).toBe('ep-bob')
    const text = JSON.stringify(fake.pushed[0].payload)
    expect(text).not.toContain('Seed Name')
    expect(text).not.toContain('0123000111')
    expect(fake.db.sales_events.filter((e) => e.kind === 'remind')).toHaveLength(1)
    await tick()
    expect(fake.pushed).toHaveLength(1)
    vi.setSystemTime(T0 + 13 * 3600_000) /* 同一个马来西亚日期的 23:00：不再推 */
    await tick()
    expect(fake.pushed).toHaveLength(1)
    vi.setSystemTime(T0 + DAY) /* 第二天：又推一次 */
    await tick()
    expect(fake.pushed).toHaveLength(2)
  })

  it('back in the pool: the agent who took it still gets the follow-up; not once someone else booked it', async () => {
    const CAROL = '00000000-0000-4000-8000-00000000000c'
    await seedLead('b1')
    await seedLead('b2', { state: 'held', holder: CAROL, claimed_at: iso(T0), result: 'appt', result_at: iso(T0), appt_at: iso(T0 + 5 * DAY) })
    fake.db.sales_lead_agents = [
      { lead_id: 'b1', uid: BOB, office_id: OFFICE, result: 'followup', result_at: iso(T0 - DAY), follow_on: '2026-12-02', appt_at: null },
      { lead_id: 'b2', uid: BOB, office_id: OFFICE, result: 'followup', result_at: iso(T0 - DAY), follow_on: '2026-12-02', appt_at: null },
    ]
    sub(BOB, 'ep-bob')
    await tick()
    expect(fake.pushed).toHaveLength(1)
    const remind = fake.db.sales_events.filter((e) => e.kind === 'remind')
    expect(remind).toEqual([expect.objectContaining({ lead_id: 'b1', uid: BOB, note: 'followup' })])
    await tick()
    expect(fake.pushed).toHaveLength(1)
  })

  it('a lead with no subscriptions is recorded so it is not retried', async () => {
    await seedLead('f2', {
      state: 'held',
      holder: BOB,
      claimed_at: iso(T0),
      result: 'appt',
      result_at: iso(T0),
      appt_at: iso(T0 + 3 * 3600_000),
    })
    await tick()
    expect(fake.db.sales_events.filter((e) => e.kind === 'remind')).toHaveLength(1)
    expect(fake.pushed).toHaveLength(0)
  })
})

describe('export', () => {
  it('attendance sums two sits on the same MYT day', async () => {
    fake.db.sales_attendance.push(
      { office_id: OFFICE, uid: BOB, sat_at: iso(T0 - 4 * 3600_000), stood_at: iso(T0 - 3 * 3600_000), reason: 'stand' },
      { office_id: OFFICE, uid: BOB, sat_at: iso(T0 - 2 * 3600_000), stood_at: iso(T0 - 2 * 3600_000 + 30 * MIN), reason: 'idle' },
    )
    const e = await exportAll()
    expect(e.body!.attendance).toEqual([{ date: '2026-12-02', name: 'Bob', firstSat: '06:00', minutes: 90 }])
  })

  it('leads carry holder name; events carry who', async () => {
    await seedLead('h1', { state: 'held', holder: BOB, claimed_at: iso(T0), result: 'npu', result_at: iso(T0) })
    fake.db.sales_events.push({ office_id: OFFICE, lead_id: 'h1', uid: BOB, kind: 'result', result: 'npu', note: null, at: iso(T0) })
    const e = await exportAll()
    expect((e.body!.leads as Row[])[0]).toMatchObject({ id: 'h1', holderName: 'Bob', state: 'held', result: 'npu' })
    expect(e.body!.events).toEqual([{ at: iso(T0), leadId: 'h1', who: 'Bob', kind: 'result', result: 'npu', note: null }])
  })
})

describe('legacy', () => {
  it('sets legacy_full', async () => {
    expect((await call({ action: 'legacy', full: true })).body).toEqual({ ok: true })
    expect(fake.db.offices[0].legacy_full).toBe(true)
    expect((await call({ action: 'legacy', full: 'yes' })).status).toBe(400)
  })
})
