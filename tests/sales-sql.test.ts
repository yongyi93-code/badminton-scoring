import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
 * supabase/036-sales.sql 的静态检查（这份 SQL 还没在任何项目上跑过）。
 * 钉的是：表都锁死（客户端碰不到）、唯一键、两个函数的关键顺序、
 * revoke/grant 的签名和函数一致。
 */

const raw = readFileSync('supabase/036-sales.sql', 'utf8')
const sql = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/--[^\n]*/g, '')
  .replace(/[ \t]+/g, ' ')

const bodies: Record<string, string> = {}
const flat = sql.replace(
  /create or replace function public\.(\w+)[\s\S]*?\$\$([\s\S]*?)\$\$/g,
  (m, name, body) => {
    bodies[name] = body.toLowerCase().replace(/\s+/g, ' ')
    return m.replace(/\$\$[\s\S]*?\$\$/, '$$BODY$$')
  },
)
const statements = flat
  .split(';')
  .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
  .filter(Boolean)

const TABLES = [
  'office_members',
  'office_join_codes',
  'sales_seats',
  'sales_leads',
  'sales_events',
  'sales_attendance',
  'sales_phone_views',
]
const tableSql = (t: string) =>
  statements.find((s) => s.startsWith(`create table if not exists public.${t} `)) ?? ''

describe('036-sales.sql', () => {
  it('每张表都建了，开了 RLS，客户端权限收掉，只给 service_role', () => {
    for (const t of TABLES) {
      expect(tableSql(t), t).not.toBe('')
      expect(statements, t).toContain(`alter table public.${t} enable row level security`)
      expect(statements, t).toContain(`revoke all on public.${t} from anon, authenticated`)
      expect(
        statements.some((s) => s.startsWith('grant ') && s.includes(` on public.${t} to service_role`)),
        t,
      ).toBe(true)
    }
  })

  it('这几张表没有任何策略', () => {
    for (const s of statements.filter((s) => s.startsWith('create policy'))) {
      for (const t of TABLES) expect(s, t).not.toMatch(new RegExp(`on (public\\.)?${t}\\b`))
    }
  })

  it('唯一键', () => {
    expect(tableSql('sales_seats')).toMatch(/uid uuid not null unique/)
    expect(tableSql('sales_seats')).toMatch(/primary key \(office_id, seat\)/)
    expect(tableSql('sales_leads')).toMatch(/unique \(office_id, phone_hash\)/)
    expect(tableSql('sales_leads')).toMatch(/unique \(office_id, source_key\)/)
    /* 清资料时号码哈希清成 null：同一个人以后再来是新线索 */
    expect(tableSql('sales_leads')).toMatch(/phone_hash text,/)
    expect(tableSql('sales_leads')).not.toMatch(/phone_hash text not null/)
    expect(tableSql('sales_leads')).toMatch(/pooled_at timestamptz,/)
    expect(tableSql('office_join_codes')).toMatch(/code_hash text not null unique/)
    expect(statements.join('\n')).toMatch(/index if not exists \w+ on public\.sales_leads \(office_id, state\)/)
  })

  it('offices 加了 scene_state / legacy_full / name', () => {
    const a = statements.find((s) => s.startsWith('alter table public.offices add column')) ?? ''
    expect(a).toMatch(/add column if not exists scene_state jsonb/)
    expect(a).toMatch(/add column if not exists legacy_full boolean not null default false/)
    expect(a).toMatch(/add column if not exists name text not null default ''/)
  })

  it('sales_claim：先拿锁、再数、和 p_max 比、更新带 state = pool', () => {
    const b = bodies.sales_claim
    const lock = b.indexOf("pg_advisory_xact_lock(hashtext('sales:'")
    const count = b.indexOf('count(*)')
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(count).toBeGreaterThan(lock)
    expect(b).toMatch(/assigned = false/)
    expect(b).toMatch(/>= p_max/)
    expect(b).toMatch(/update public\.sales_leads[\s\S]*where id = p_lead and office_id = p_office and state = 'pool'/)
    expect(b).toMatch(/'taken'/)
    expect(b).toMatch(/'full'/)
    const upd = b.match(/update public\.sales_leads set ([\s\S]*?) where id = p_lead/)
    expect(upd).not.toBeNull()
    for (const f of ['assigned = false', 'result = null', 'result_at = null', 'follow_on = null', 'appt_at = null'])
      expect(upd![1], f).toContain(f)
    expect(b).toMatch(/'claim'/)
  })

  it('sales_claim_next：先拿锁再数（不算分配的、不算约到的），没人拿过的先、新的先，跳过别人锁着的，记下拿过', () => {
    const b = bodies.sales_claim_next
    const lock = b.indexOf("pg_advisory_xact_lock(hashtext('sales:'")
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(b.indexOf('count(*)')).toBeGreaterThan(lock)
    expect(b).toMatch(/assigned = false\s+and result is distinct from 'appt'/)
    expect(b).toMatch(/>= p_max/)
    expect(b).toContain('order by l.ever_claimed asc, l.received_at desc')
    expect(b).toContain('for update skip locked')
    expect(b).toContain('not exists (select 1 from public.sales_lead_agents a where a.lead_id = l.id and a.uid = p_uid)')
    expect(b).toContain('ever_claimed = true')
    expect(b).toContain('insert into public.sales_lead_agents')
    expect(b).toContain("'empty'")
    expect(b).toContain("'claim'")
  })

  it('part time：成员带 parttime / expires_at；link 只存哈希，客户端碰不到', () => {
    const all = statements.join(' ')
    expect(all).toContain('alter table public.office_members add column if not exists parttime boolean not null default false')
    expect(all).toContain('alter table public.office_members add column if not exists expires_at timestamptz')
    expect(tableSql('sales_pt_links')).toContain('token_hash text primary key')
    expect(tableSql('sales_pt_links')).not.toMatch(/\btoken text/)
    expect(statements).toContain('revoke all on public.sales_pt_links from anon, authenticated')
  })

  it('sales_lead_agents：每人每条一行，客户端碰不到', () => {
    expect(tableSql('sales_lead_agents')).toContain('primary key (lead_id, uid)')
    expect(tableSql('sales_lead_agents')).toContain('references public.sales_leads (id) on delete cascade')
    expect(statements).toContain('revoke all on public.sales_lead_agents from anon, authenticated')
    expect(statements.join(' ')).toContain(
      'alter table public.sales_leads add column if not exists ever_claimed boolean not null default false',
    )
  })

  it('走来走去的频道：只有组长和没移除、没过期的成员，只放行广播', () => {
    const b = bodies.sales_walk_ok
    expect(b).toContain("p_topic like 'sales-walk:%'")
    expect(b).toContain('auth.uid() is not null')
    expect(b).toContain('o.owner_uid = auth.uid()')
    expect(b).toContain('m.removed_at is null')
    expect(b).toContain('m.expires_at is null or m.expires_at > now()')
    expect(b).toContain('substr(p_topic, 12)')
    expect('sales-walk:'.length + 1).toBe(12)
    const pol = statements.filter((st) => st.startsWith('create policy') && st.includes('on realtime.messages'))
    expect(pol).toHaveLength(2)
    for (const p of pol) {
      expect(p).toContain('to authenticated')
      expect(p).toContain("realtime.messages.extension = 'broadcast' and public.sales_walk_ok(realtime.topic())")
    }
    expect(statements).toContain('revoke all on function public.sales_walk_ok(text) from anon')
  })

  it('sales_sit：先删旧座位、再插入，撞唯一键返回 taken', () => {
    const b = bodies.sales_sit
    const del = b.indexOf('delete from public.sales_seats')
    const ins = b.indexOf('insert into public.sales_seats')
    expect(del).toBeGreaterThanOrEqual(0)
    expect(ins).toBeGreaterThan(del)
    expect(b).toMatch(/'moved'/)
    expect(b).toMatch(/exception when unique_violation or deadlock_detected then return 'taken'/)
    expect(b).toMatch(/insert into public\.sales_attendance/)
  })

  it('sales_stand 删座位并关出勤', () => {
    const b = bodies.sales_stand
    expect(b).toMatch(/delete from public\.sales_seats/)
    expect(b).toMatch(/update public\.sales_attendance/)
  })

  it('函数都是 security definer、固定 search_path、签名对得上 revoke/grant', () => {
    const sigs: Record<string, string> = {
      sales_claim: 'uuid, text, uuid, integer',
      sales_claim_next: 'uuid, text, integer',
      sales_sit: 'uuid, text, integer',
      sales_stand: 'uuid, text',
    }
    for (const [name, sig] of Object.entries(sigs)) {
      const def = sql.match(new RegExp(`create or replace function public\\.${name}\\(([\\s\\S]*?)\\)\\s*returns`))
      expect(def, name).not.toBeNull()
      expect(sql, name).toMatch(/security definer\s+set search_path = public/)
      expect(statements, name).toContain(`revoke all on function public.${name}(${sig}) from public`)
      expect(statements, name).toContain(`revoke all on function public.${name}(${sig}) from anon, authenticated`)
      expect(statements, name).toContain(`grant execute on function public.${name}(${sig}) to service_role`)
    }
  })
})
