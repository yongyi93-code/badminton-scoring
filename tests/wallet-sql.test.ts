import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
 * supabase/033-wallet.sql 的静态检查。
 *
 * 真正的门（谁写得进账本）在 SQL 里，而这份 SQL 还没在任何项目上跑过，
 * 所以这里只读文本：把注释剥掉，再逐条语句看。钉的是几件「悄悄错了
 * 就等于钱能被客户端自己印出来」的事：
 *
 *   · 六张表都开了 RLS
 *   · 账本 / 已买 / 办公室布局：只有「看自己那几行」的 select 策略，
 *     没有任何 insert / update / delete / all 策略
 *   · offices（有 key_hash）和 wallet_config 对客户端完全没有策略；
 *     shop_catalog 只许读
 *   · 客户端角色连表级的写权限也收掉（不只靠 RLS）
 *   · wallet_spend 只有 service_role 能执行
 *   · 文件能重复跑
 */

const raw = readFileSync('supabase/033-wallet.sql', 'utf8')

// 去掉 /* */ 和 -- 注释，免得注释里的字样骗过断言
const sql = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/--[^\n]*/g, '')
  .replace(/[ \t]+/g, ' ')

// 按分号切；$$ 函数体里的分号会切碎，所以先把 $$…$$ 整块换成占位
const bodies: string[] = []
const flat = sql.replace(/\$\$[\s\S]*?\$\$/g, (m) => {
  bodies.push(m)
  return '$$BODY$$'
})
const statements = flat
  .split(';')
  .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
  .filter(Boolean)

const TABLES = [
  'wallet_entries',
  'shop_catalog',
  'owned_items',
  'offices',
  'office_layouts',
  'wallet_config',
]

const policies = statements
  .filter((s) => s.startsWith('create policy'))
  .map((s) => {
    const m = s.match(/^create policy "?([\w ]+?)"? on (?:public\.)?(\w+) (.*)$/)
    expect(m, s).not.toBeNull()
    return { name: m![1], table: m![2], rest: m![3] }
  })
const policiesOn = (t: string) => policies.filter((p) => p.table === t)

describe('033-wallet.sql', () => {
  it('六张表都建了，且都开了 RLS', () => {
    for (const t of TABLES) {
      expect(statements, t).toContain(
        `alter table public.${t} enable row level security`,
      )
      expect(
        statements.some((s) =>
          new RegExp(`^create table if not exists public\\.${t} \\(`).test(s),
        ),
        t,
      ).toBe(true)
    }
  })

  it('没有任何一条策略是 insert / update / delete / all', () => {
    for (const p of policies) {
      expect(p.rest, `${p.table}/${p.name}`).toMatch(/^for select /)
    }
  })

  it('账本、已买、办公室布局：只有 select，且只看自己那行', () => {
    for (const t of ['wallet_entries', 'owned_items', 'office_layouts']) {
      const ps = policiesOn(t)
      expect(ps, t).toHaveLength(1)
      expect(ps[0].rest, t).toMatch(/^for select to authenticated using \( ?uid = \(?select auth\.uid\(\)\)? ?\)$|^for select to authenticated using \( ?uid = auth\.uid\(\) ?\)$/)
    }
  })

  it('offices 和 wallet_config 对客户端没有任何策略；商品表只许读', () => {
    expect(policiesOn('offices')).toHaveLength(0)
    expect(policiesOn('wallet_config')).toHaveLength(0)
    const cat = policiesOn('shop_catalog')
    expect(cat.length).toBeLessThanOrEqual(1)
    for (const p of cat) expect(p.rest).toMatch(/^for select /)
  })

  it('客户端角色在这些表上没有写权限（表级也收掉）', () => {
    for (const t of TABLES) {
      const revoked = statements.some(
        (s) =>
          s.startsWith(`revoke `) &&
          s.includes(`on public.${t} from`) &&
          s.includes('anon') &&
          s.includes('authenticated') &&
          /insert|all/.test(s) &&
          /update|all/.test(s) &&
          /delete|all/.test(s),
      )
      expect(revoked, t).toBe(true)
    }
    // 不能有任何 grant 把写权限给 anon / authenticated
    for (const s of statements.filter((x) => x.startsWith('grant '))) {
      if (/ to (.*)(anon|authenticated)/.test(s)) {
        expect(s, s).not.toMatch(/insert|update|delete|\ball\b|truncate/)
      }
    }
  })

  it('wallet_balances 是 security_invoker 视图，按 uid 汇总', () => {
    const v = statements.find((s) =>
      s.startsWith('create or replace view public.wallet_balances'),
    )
    expect(v).toBeDefined()
    expect(v).toContain('security_invoker = true')
    expect(v).toMatch(/sum\(amount\)/)
    expect(v).toMatch(/group by uid/)
  })

  it('账本约束：来源白名单、(source, ref) 唯一、级联删除', () => {
    const t = statements.find((s) =>
      s.startsWith('create table if not exists public.wallet_entries'),
    )!
    for (const src of [
      'opening_balance',
      'rally_match',
      'office_sale',
      'office_convert',
      'office_commission',
      'spend_shop',
    ]) {
      expect(t, src).toContain(`'${src}'`)
    }
    expect(t).toContain('unique (source, ref)')
    expect(t).toContain('references auth.users on delete cascade')
    const owned = statements.find((s) =>
      s.startsWith('create table if not exists public.owned_items'),
    )!
    expect(owned).toContain('unique nulls not distinct (uid, item_id, player_id)')
  })

  it('wallet_config 种了六个键，start_at 是 null，opened 是 false', () => {
    const seed = statements.find((s) =>
      s.startsWith('insert into public.wallet_config'),
    )!
    expect(seed).toBeDefined()
    expect(seed).toContain("'start_at', 'null'::jsonb")
    expect(seed).toContain("'opened', 'false'::jsonb")
    expect(seed).toContain("'office_sale', '300'::jsonb")
    expect(seed).toContain("'office_convert', '1000'::jsonb")
    expect(seed).toContain("'office_commission_pct', '50'::jsonb")
    // 不封顶：封顶种成 JSON null
    expect(seed).toContain("'office_monthly_cap', 'null'::jsonb")
    expect(seed).not.toContain("'office_commission',")
    // 重跑不能把部署时填的 start_at 盖回 null
    expect(seed).toMatch(/on conflict \(key\) do nothing$/)
  })

  it('wallet_spend：security definer、加锁、查余额、只有 service_role 能跑', () => {
    const fn = bodies.join('\n').toLowerCase()
    expect(fn).toContain('pg_advisory_xact_lock(hashtext(p_uid::text))')
    expect(fn).toMatch(/balance|sum\(amount\)/)
    expect(fn).toContain("'spend_shop'")

    // 并发性质：先锁，再读余额，再写；重复 ref 的检查在锁之后、且认 uid 和金额
    const idx = (re: RegExp) => fn.search(re)
    const iLock = idx(/pg_advisory_xact_lock\(hashtext\(p_uid::text\)\)/)
    const iDup = idx(/from public\.wallet_entries\s+where source = 'spend_shop' and ref = p_ref/)
    const iSum = idx(/sum\(amount\)/)
    const iFalse = idx(/return false/)
    const iIns = idx(/insert into public\.wallet_entries/)
    expect(iLock).toBeGreaterThanOrEqual(0)
    expect(iLock).toBeLessThan(iDup)
    expect(iDup).toBeLessThan(iSum)
    expect(iSum).toBeLessThan(iFalse)
    expect(iFalse).toBeLessThan(iIns)
    // 函数里第一个 return 必须在锁之后
    expect(idx(/return /)).toBeGreaterThan(iLock)
    // 只有同 uid、同金额才算重试；否则报错
    expect(fn).toMatch(/prev_uid = p_uid and prev_amount = -p_amount/)
    expect(fn).toMatch(/raise exception 'wallet_spend: ref/)
    expect(fn).toContain("values (p_uid, -p_amount, 'spend_shop', p_ref, p_note)")

    const head = statements.find((s) =>
      s.startsWith('create or replace function public.wallet_spend'),
    )!
    expect(head).toContain('returns boolean')
    expect(head).toContain('security definer')
    expect(head).toMatch(/set search_path = (public|'')/)

    const sig = 'public.wallet_spend(uuid, integer, text, jsonb)'
    expect(statements).toContain(`revoke all on function ${sig} from public`)
    expect(statements).toContain(
      `revoke all on function ${sig} from anon, authenticated`,
    )
    expect(statements).toContain(
      `grant execute on function ${sig} to service_role`,
    )
    // 除了 service_role 没人被 grant 过它
    for (const s of statements.filter(
      (x) => x.startsWith('grant execute') && x.includes('wallet_spend'),
    )) {
      expect(s).toMatch(/ to service_role$/)
    }
  })

  /*
   * wallet_debit：出钱（加注输、冲掉一笔赢的）都走它，扣到 0 为止。
   * 和 wallet_spend 同一把锁，所以「同时花钱 + 同时被扣」也排队，
   * 余额不会被两边各读一次旧值扣成负数。
   */
  it('wallet_debit：security definer、同一把锁、扣到 0 为止、只有 service_role 能跑', () => {
    const m = sql.match(
      /create or replace function public\.wallet_debit\(([\s\S]*?)\)\s*returns (\w+)[\s\S]*?\$\$([\s\S]*?)\$\$/i,
    )
    expect(m, 'wallet_debit 不在').not.toBeNull()
    const params = m![1].replace(/\s+/g, ' ').toLowerCase()
    expect(params).toMatch(/p_uid uuid, p_amount integer, p_source text, p_ref text, p_note jsonb/)
    expect(m![2].toLowerCase()).toBe('integer')
    const fn = m![3].replace(/\s+/g, ' ').toLowerCase()

    const head = statements.find((s) =>
      s.startsWith('create or replace function public.wallet_debit'),
    )!
    expect(head).toContain('security definer')
    expect(head).toMatch(/set search_path = (public|'')/)

    // 先锁，再看 ref 用没用过，再读余额，再写；写的是 -least(要扣的, 余额)
    const at = (re: RegExp) => fn.search(re)
    const iLock = at(/pg_advisory_xact_lock\(hashtext\(p_uid::text\)\)/)
    const iDup = at(/from public\.wallet_entries where source = p_source and ref = p_ref/)
    const iSum = at(/sum\(amount\)/)
    const iLeast = at(/least\(p_amount/)
    const iIns = at(/insert into public\.wallet_entries/)
    expect(iLock).toBeGreaterThanOrEqual(0)
    expect(iLock).toBeLessThan(iDup)
    expect(iDup).toBeLessThan(iSum)
    expect(iSum).toBeLessThan(iLeast)
    expect(iLeast).toBeLessThan(iIns)
    expect(at(/return /)).toBeGreaterThan(iLock)
    // 0 就不写；写的时候撞同一个 ref 什么都不做
    expect(fn).toMatch(/if take <= 0 then return 0/)
    expect(fn).toContain('values (p_uid, -take, p_source, p_ref, p_note)')
    expect(fn).toContain('on conflict (source, ref) do nothing')
    // 余额本身是负的（不该有，但万一）也不会扣出负数
    expect(fn).toMatch(/least\(p_amount, greatest\(bal, 0\)\)/)

    const sig = 'public.wallet_debit(uuid, integer, text, text, jsonb)'
    expect(statements).toContain(`revoke all on function ${sig} from public`)
    expect(statements).toContain(`revoke all on function ${sig} from anon, authenticated`)
    expect(statements).toContain(`grant execute on function ${sig} to service_role`)
    for (const s of statements.filter(
      (x) => x.startsWith('grant execute') && x.includes('wallet_debit'),
    )) {
      expect(s).toMatch(/ to service_role$/)
    }
  })

  /*
   * wallet_buy：扣钱和记「买了」必须是同一个事务。
   *
   * 分成两次调用的话，扣完钱、记「买了」之前函数一挂，钱就没了、东西也没有。
   * 所以一个函数里做完：先锁（和花钱、被扣同一把），再看买过没有，
   * 再看钱够不够，最后两行一起写。
   */
  it('wallet_buy：同一把锁 → 买过没有 → 钱够不够 → 扣钱和记已买一起写；只有 service_role 能跑', () => {
    const m = sql.match(
      /create or replace function public\.wallet_buy\(([\s\S]*?)\)\s*returns (\w+)[\s\S]*?\$\$([\s\S]*?)\$\$/i,
    )
    expect(m, 'wallet_buy 不在').not.toBeNull()
    const params = m![1].replace(/\s+/g, ' ').trim().toLowerCase()
    expect(params).toBe('p_uid uuid, p_item text, p_player text, p_price integer, p_ref text')
    expect(m![2].toLowerCase()).toBe('text')
    const fn = m![3].replace(/\s+/g, ' ').toLowerCase()

    const head = statements.find((s) =>
      s.startsWith('create or replace function public.wallet_buy'),
    )!
    expect(head).toContain('security definer')
    expect(head).toMatch(/set search_path = (public|'')/)

    const at = (re: RegExp) => fn.search(re)
    const iLock = at(/pg_advisory_xact_lock\(hashtext\(p_uid::text\)\)/)
    const iOwned = at(/from public\.owned_items/)
    const iRetOwned = at(/return 'owned'/)
    const iSum = at(/sum\(amount\)/)
    const iRetMoney = at(/return 'money'/)
    const iSpend = at(/insert into public\.wallet_entries/)
    const iOwn = at(/insert into public\.owned_items/)
    const iOk = at(/return 'ok'/)
    expect(iLock).toBeGreaterThanOrEqual(0)
    expect(iLock).toBeLessThan(iOwned)
    expect(iOwned).toBeLessThan(iRetOwned)
    expect(iRetOwned).toBeLessThan(iSum)
    expect(iSum).toBeLessThan(iRetMoney)
    expect(iRetMoney).toBeLessThan(iSpend)
    expect(iSpend).toBeLessThan(iOwn)
    expect(iOwn).toBeLessThan(iOk)
    // 第一个 return 在锁之后
    expect(at(/return /)).toBeGreaterThan(iLock)
    // 「买过没有」要认 player_id 是空的那种（办公室的东西）
    expect(fn).toContain('player_id is not distinct from p_player')
    expect(fn).toContain("values (p_uid, -p_price, 'spend_shop', p_ref,")
    expect(fn).toContain('values (p_uid, p_item, p_player)')
    // 价钱不是正数直接报错，不能「买」出钱来
    expect(fn).toMatch(/if p_price is null or p_price <= 0 then raise exception/)

    const sig = 'public.wallet_buy(uuid, text, text, integer, text)'
    expect(statements).toContain(`revoke all on function ${sig} from public`)
    expect(statements).toContain(`revoke all on function ${sig} from anon, authenticated`)
    expect(statements).toContain(`grant execute on function ${sig} to service_role`)
    for (const s of statements.filter(
      (x) => x.startsWith('grant execute') && x.includes('wallet_buy'),
    )) {
      expect(s).toMatch(/ to service_role$/)
    }
  })

  /*
   * office_earn：办公室进账（和可选的每月封顶）必须在锁里算。
   *
   * 「先数本月进了多少、再写」要是分两次调用，办公室同时报两次就会
   * 各读一次旧的数、一起付过封顶。所以和花钱同一把锁，一个函数里
   * 数完、写完。封顶是 null = 不封顶。佣金 = 金额 × pct / 100 向下取整，
   * 涨了补差（ref 带目标数，重报撞唯一键）。
   */
  it('office_earn：同一把锁 → 数本月办公室进账 → 记过的跳过 → 封顶（可空）放不下算 capped；只有 service_role 能跑', () => {
    const m = sql.match(
      /create or replace function public\.office_earn\(([\s\S]*?)\)\s*returns (\w+)[\s\S]*?\$\$([\s\S]*?)\$\$/i,
    )
    expect(m, 'office_earn 不在').not.toBeNull()
    const params = m![1].replace(/\s+/g, ' ').trim().toLowerCase()
    expect(params).toBe(
      'p_uid uuid, p_office text, p_events jsonb, p_amounts jsonb, p_cap integer, p_month_start timestamptz',
    )
    expect(m![2].toLowerCase()).toBe('jsonb')
    const fn = m![3].replace(/\s+/g, ' ').toLowerCase()

    const head = statements.find((s) =>
      s.startsWith('create or replace function public.office_earn'),
    )!
    expect(head).toContain('security definer')
    expect(head).toMatch(/set search_path = (public|'')/)

    const at = (re: RegExp) => fn.search(re)
    const iLock = at(/pg_advisory_xact_lock\(hashtext\(p_uid::text\)\)/)
    const iSum = at(/sum\(amount\)/)
    const iLoop = at(/jsonb_array_elements\(p_events\)/)
    const iDup = at(/from public\.wallet_entries where source = v_source and ref = v_ref/)
    const iCap = at(/p_cap is not null and used \+ amt > p_cap/)
    const iIns = at(/insert into public\.wallet_entries/)
    expect(iLock).toBeGreaterThanOrEqual(0)
    expect(iLock).toBeLessThan(iSum)
    expect(iSum).toBeLessThan(iLoop)
    expect(iLoop).toBeLessThan(iDup)
    expect(iDup).toBeLessThan(iCap)
    expect(iCap).toBeLessThan(iIns)
    expect(at(/return /)).toBeGreaterThan(iLock)
    // 本月 = 这个人、三种办公室来源、created_at 从月初起
    expect(fn).toMatch(/where uid = p_uid and source in \('office_sale', 'office_convert', 'office_commission'\) and created_at >= p_month_start/)
    // 只认三种 kind；金额不是正数就跳过
    expect(fn).toMatch(/kind not in \('sale', 'convert', 'commission'\)/)
    expect(fn).toMatch(/amt is null or amt <= 0/)
    expect(fn).toContain("v_ref := p_office || ':' || row_id || ':' || kind")
    // 佣金：金额 × pct / 100 向下取整；已付 = 同一行 ref 前缀的和（不用 like）；只补差
    expect(fn).toMatch(/floor\(\(?ev->>'amount'\)::numeric \* \(p_amounts->>'commission_pct'\)::numeric \/ 100\)/)
    expect(fn).toMatch(/left\(ref, length\(v_prefix\)\) = v_prefix/)
    expect(fn).not.toMatch(/ like /)
    expect(fn).toMatch(/target <= paid/)
    expect(fn).toContain("v_ref := v_prefix || target")
    expect(fn).toContain('on conflict (source, ref) do nothing')
    expect(fn).toMatch(/jsonb_build_object\('credited', credited, 'capped', capped\)/)

    const sig = 'public.office_earn(uuid, text, jsonb, jsonb, integer, timestamptz)'
    expect(statements).toContain(`revoke all on function ${sig} from public`)
    expect(statements).toContain(`revoke all on function ${sig} from anon, authenticated`)
    expect(statements).toContain(`grant execute on function ${sig} to service_role`)
    for (const s of statements.filter(
      (x) => x.startsWith('grant execute') && x.includes('office_earn'),
    )) {
      expect(s).toMatch(/ to service_role$/)
    }
  })

  /*
   * wallet-settle 要往 errors 写「ownerId 不是存在的账号」。015 只给了
   * service_role select；这里补 insert，而且 errors 不在（没跑过 015）
   * 也不能让整个文件跑不下去。
   */
  it('service_role 能往 errors 写一条，且 errors 不在也不报错', () => {
    const body = bodies.find((b) => /grant insert on public\.errors to service_role/i.test(b))
    expect(body, 'errors 的 grant 不在').toBeDefined()
    expect(body!).toMatch(/to_regclass\('public\.errors'\) is not null/i)
  })

  it('可以重复跑：建表 if not exists，函数 create or replace，策略先 drop', () => {
    for (const s of statements) {
      if (s.startsWith('create table')) expect(s).toContain('if not exists')
      if (s.startsWith('create view') || s.startsWith('create function'))
        throw new Error(`not re-runnable: ${s}`)
      if (s.startsWith('create index')) expect(s).toContain('if not exists')
    }
    for (const p of policies) {
      expect(statements, p.name).toContain(
        `drop policy if exists "${p.name}" on public.${p.table}`,
      )
    }
  })

  /* wallet-settle 每次都按 note->>'matchId' 找这一场的几笔 */
  it('账本有 (source, note->>matchId) 的索引', () => {
    const idx = statements.find((s) => s.startsWith('create index if not exists wallet_entries_match_idx'))
    expect(idx, '索引不在').toBeDefined()
    expect(idx!).toContain("on public.wallet_entries (source, (note->>'matchid'))")
  })

  /* 一个坏 ownerId 不能让整批写失败：先问 auth.users 里真有哪些 */
  it('wallet_known_users：security definer、读 auth.users、只有 service_role 能跑', () => {
    const sig = 'public.wallet_known_users(uuid[])'
    const def = statements.find((s) => s.startsWith('create or replace function public.wallet_known_users'))
    expect(def).toBeDefined()
    expect(def!).toContain('security definer')
    expect(def!).toContain('set search_path')
    expect(bodies.join('\n').toLowerCase()).toContain('from auth.users')
    expect(statements).toContain(`revoke all on function ${sig} from public`)
    expect(statements).toContain(`revoke all on function ${sig} from anon, authenticated`)
    expect(statements).toContain(`grant execute on function ${sig} to service_role`)
  })

  /*
   * App 靠它决定用不用钱包：只回一个布尔值，谁都能问；
   * 要 start_at 填了**而且** opened 是 true（上线脚本 --apply 写完才改）
   */
  it('wallet_is_open：security definer，看 opened 和 start_at，anon / authenticated 都能问', () => {
    const def = statements.find((s) => s.startsWith('create or replace function public.wallet_is_open()'))
    expect(def).toBeDefined()
    expect(def!).toContain('returns boolean')
    expect(def!).toContain('security definer')
    const body = bodies.find((b) => /key = 'opened'/.test(b))
    expect(body, 'wallet_is_open 的函数体不在').toBeDefined()
    expect(body!).toMatch(/value = 'true'::jsonb/)
    expect(body!).toMatch(/key = 'start_at'/)
    expect(body!).toMatch(/\band\b/)
    expect(statements).toContain('revoke all on function public.wallet_is_open() from public')
    expect(statements).toContain(
      'grant execute on function public.wallet_is_open() to anon, authenticated, service_role',
    )
  })

  it('开头写明还没在任何项目上跑过', () => {
    expect(raw.slice(0, 1500)).toMatch(/还没|没有.*跑过|NOT been run/)
  })
})
