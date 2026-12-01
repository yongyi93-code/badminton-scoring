-- ===================================================================
-- 钱包：一本账（wallet_entries）+ 商品表 + 已买清单 + 办公室 + 布局
--
-- 在 Supabase 后台 SQL Editor 里整段贴进去跑一次。可以重复跑。
-- 不依赖前面哪个文件，只用 auth.users 和 service_role。
--
-- 状态：这个文件**还没在任何 Supabase 项目上跑过**（本机只有静态检查，
-- tests/wallet-sql.test.ts）。第一次上线前先在测试项目里贴一遍、
-- 再进正式项目。
--
-- -------------------------------------------------------------------
-- 一、为什么要有一本服务器记的账
--
-- 之前金币只存在手机里，改一下本地存储就能给自己加钱。现在每一次
-- 金币变动 = 账本里的一行（amount 正数是进、负数是出），余额就是这些
-- 行加起来。没有「余额」这一列可以被改。
--
-- 写账本的**只有 Edge Function**（用 service key）。客户端：
--   · 只能 select 自己那几行
--   · 没有 insert / update / delete 的策略 —— RLS 默认拒绝
--   · 表级的写权限也收掉了（revoke）。Supabase 默认把新表的全部权限
--     给了 anon / authenticated，只靠「没写策略」是一层，这里再补一层
--
-- 来源 source 是白名单（check），ref 是这一笔的「身份证」：
--   rally_match        <matchId>:<playerId>@<endedAt>，作废是 …:void，恢复是 …:unvoid
--                      （第二轮起 …:void2 / …:unvoid2 …，见 wallet-settle）
--   opening_balance    opening:<playerId>
--   office_sale / office_convert   <officeId>:<rowId>:<kind>（由 office_earn 写，见第十一节）
--   office_commission              <officeId>:<rowId>:commission:<这一行累计该得的币数>（同上）
--   spend_shop         买东西（由 wallet_buy 写，见第十节；wallet_spend 也写它）
-- unique (source, ref) 让同一笔重放时撞唯一键，而不是记两遍。
--
-- -------------------------------------------------------------------
-- 二、其余几张表
--
--   shop_catalog   商品和价格。登录的人可以读（要显示价钱），不能写
--   owned_items    谁买了什么。player_id 可以是空（买给整个账号的）；
--                  unique nulls not distinct 让「空」也算重复，不能买两次
--                  （要 Postgres 15+，Supabase 现在都是）
--   offices        办公室（办公室 app 那一头）。key_hash 是钥匙的哈希，
--                  **客户端一条策略都没有**，连自己那行都读不到
--   office_layouts 办公室摆设，只读自己的，写走 Edge Function
--   wallet_config  规则数字。客户端读不到，也没有策略
--
-- wallet_config 里的 start_at：**部署的时候再填**（这里种的是 JSON null）。
-- 函数把 null 当成「钱包还没开始」。重复跑这个文件不会把已经填好的
-- start_at 盖回 null（on conflict do nothing）。
--
-- -------------------------------------------------------------------
-- 三、wallet_spend：花钱必须原子
--
-- 「查余额、再扣」要是分两步，同一个人同时点两下就会花出两份钱。
-- 所以整件事放进一个函数：先对这个 uid 拿一把事务级的锁
-- （pg_advisory_xact_lock），同一个人的两次花钱就排队；余额不够
-- 返回 false，够了就写一行 spend_shop（负数）。
--
--   · 同一个 ref、同一个人、同一个金额再来一次：不重复扣，返回 true
--     （调用方重试是安全的）；ref 被别人或别的金额用过：报错
--   · security definer + 固定 search_path，所以只能 service_role 能跑；
--     Postgres 新建函数默认谁都能 execute，下面紧跟着 revoke
--
-- -------------------------------------------------------------------
-- 四、wallet_debit：被扣钱也必须原子，而且扣到 0 为止
--
-- 加注输了扣 60、一场赢的被作废要冲回去 —— 这些负数不是本人点的，
-- 余额可能早就不够了。规矩是「余额永远不低于 0」（和 App 里一直以来的
-- max(0, …) 一样），所以真扣的是 min(要扣的, 余额)，0 就一行都不写。
--
-- 和 wallet_spend 拿**同一把锁**：同一个人一边花钱一边被扣，两边排队，
-- 不会各读一次旧余额、一起扣成负数。
--
--   · ref 已经有了：返回 0，不重复扣（wallet-settle 重试是安全的）
--   · 返回真扣掉的数；调用方靠它知道这一次到底写没写
--   · 正数（进钱）不走这里，直接 insert … on conflict do nothing
--
-- 文件最后还给 service_role 补了 errors 的 insert（015 只给了 select）：
-- wallet-settle 碰到 ownerId 不是存在的账号时要在那里留一条。errors 不在
-- （没跑过 015）就跳过，不让这个文件因此跑不下去。
-- ===================================================================

-- -------------------------------------------------------------------
-- 一、账本
-- -------------------------------------------------------------------
create table if not exists public.wallet_entries (
  id bigserial primary key,
  uid uuid not null references auth.users on delete cascade,
  amount integer not null,
  source text not null check (source in (
    'opening_balance',
    'rally_match',
    'office_sale',
    'office_convert',
    'office_commission',
    'spend_shop'
  )),
  ref text not null,
  note jsonb,
  created_at timestamptz not null default now(),
  unique (source, ref)
);

create index if not exists wallet_entries_uid_idx
  on public.wallet_entries (uid);

-- wallet-settle 每次都按「这一场」找它记过的几笔（note->>'matchId'）。
-- 没有这条索引就是整本账从头扫一遍，账越长越慢
create index if not exists wallet_entries_match_idx
  on public.wallet_entries (source, (note->>'matchId'));

alter table public.wallet_entries enable row level security;

revoke all on public.wallet_entries from anon, authenticated;
grant select on public.wallet_entries to authenticated;
grant select, insert on public.wallet_entries to service_role;
grant usage on sequence public.wallet_entries_id_seq to service_role;

drop policy if exists "wallet_entries read own" on public.wallet_entries;
create policy "wallet_entries read own" on public.wallet_entries
  for select to authenticated
  using (uid = auth.uid());

-- 余额：每个人一行。security_invoker 让它按「查的人」的权限读账本，
-- 于是上面那条 RLS 照样管着它（默认的视图按建它的人读，会绕过去）
create or replace view public.wallet_balances
with (security_invoker = true) as
  select uid, sum(amount) as balance
  from public.wallet_entries
  group by uid;

revoke all on public.wallet_balances from anon, authenticated;
grant select on public.wallet_balances to authenticated, service_role;

-- -------------------------------------------------------------------
-- 二、商品表
-- -------------------------------------------------------------------
create table if not exists public.shop_catalog (
  item_id text primary key,
  app text not null check (app in ('rally', 'office')),
  price integer not null check (price >= 0),
  min_level integer not null default 0,
  active boolean not null default true
);

alter table public.shop_catalog enable row level security;

revoke all on public.shop_catalog from anon, authenticated;
grant select on public.shop_catalog to authenticated;
grant select, insert, update, delete on public.shop_catalog to service_role;

drop policy if exists "shop_catalog read" on public.shop_catalog;
create policy "shop_catalog read" on public.shop_catalog
  for select to authenticated
  using (true);

-- -------------------------------------------------------------------
-- 三、已买清单
-- -------------------------------------------------------------------
create table if not exists public.owned_items (
  uid uuid not null references auth.users on delete cascade,
  item_id text not null references public.shop_catalog (item_id),
  player_id text,
  bought_at timestamptz not null default now(),
  unique nulls not distinct (uid, item_id, player_id)
);

create index if not exists owned_items_uid_idx
  on public.owned_items (uid);

alter table public.owned_items enable row level security;

revoke all on public.owned_items from anon, authenticated;
grant select on public.owned_items to authenticated;
grant select, insert on public.owned_items to service_role;

drop policy if exists "owned_items read own" on public.owned_items;
create policy "owned_items read own" on public.owned_items
  for select to authenticated
  using (uid = auth.uid());

-- -------------------------------------------------------------------
-- 四、办公室（key_hash 是秘密：客户端没有任何策略）
-- -------------------------------------------------------------------
create table if not exists public.offices (
  id text primary key,
  owner_uid uuid not null unique references auth.users on delete cascade,
  key_hash text not null unique,
  created_at timestamptz not null default now()
);

alter table public.offices enable row level security;

revoke all on public.offices from anon, authenticated;
grant select, insert, update, delete on public.offices to service_role;

-- -------------------------------------------------------------------
-- 五、办公室摆设
-- -------------------------------------------------------------------
create table if not exists public.office_layouts (
  uid uuid primary key references auth.users on delete cascade,
  layout jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

alter table public.office_layouts enable row level security;

revoke all on public.office_layouts from anon, authenticated;
grant select on public.office_layouts to authenticated;
grant select, insert, update, delete on public.office_layouts to service_role;

drop policy if exists "office_layouts read own" on public.office_layouts;
create policy "office_layouts read own" on public.office_layouts
  for select to authenticated
  using (uid = auth.uid());

-- -------------------------------------------------------------------
-- 六、规则数字（客户端读不到）
-- -------------------------------------------------------------------
create table if not exists public.wallet_config (
  key text primary key,
  value jsonb not null
);

alter table public.wallet_config enable row level security;

revoke all on public.wallet_config from anon, authenticated;
grant select, insert, update on public.wallet_config to service_role;

-- start_at 部署时再填；null = 钱包还没开始。重跑不覆盖已有的值
-- 办公室进账（老板定的）：成交 300 币，转贷款 1000 币，佣金 = 佣金金额（RM）的
-- office_commission_pct%（50 → 20000 令吉给 10000 币，向下取整）。
-- office_monthly_cap 是 null = 不封顶；以后老板要封，填一个非负整数就行
-- opened 由 scripts/wallet-opening.ts --apply 写完全部开户余额之后改成 true
-- （见第十二节 wallet_is_open）。在那之前 App 照旧用本地金币
insert into public.wallet_config (key, value) values
  ('start_at', 'null'::jsonb),
  ('opened', 'false'::jsonb),
  ('office_sale', '300'::jsonb),
  ('office_convert', '1000'::jsonb),
  ('office_commission_pct', '50'::jsonb),
  ('office_monthly_cap', 'null'::jsonb)
on conflict (key) do nothing;

-- -------------------------------------------------------------------
-- 七、花钱
-- -------------------------------------------------------------------
create or replace function public.wallet_spend(
  p_uid uuid,
  p_amount integer,
  p_ref text,
  p_note jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  bal bigint;
  prev_uid uuid;
  prev_amount integer;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'wallet_spend: amount must be positive';
  end if;

  -- 同一个人的花钱排队；锁跟着事务走，提交或回滚自动放
  perform pg_advisory_xact_lock(hashtext(p_uid::text));

  -- 同一个 ref 已经有一行：只有「同一个人、同一个金额」才算重试，
  -- 当成功、不重复扣；ref 被别人或别的金额用过就报错，绝不能
  -- 在没扣钱的情况下说「付过了」
  select uid, amount into prev_uid, prev_amount
  from public.wallet_entries
  where source = 'spend_shop' and ref = p_ref;

  if found then
    if prev_uid = p_uid and prev_amount = -p_amount then
      return true;
    end if;
    raise exception 'wallet_spend: ref % already used by a different spend', p_ref;
  end if;

  select coalesce(sum(amount), 0) into bal
  from public.wallet_entries
  where uid = p_uid;

  if bal < p_amount then
    return false;
  end if;

  insert into public.wallet_entries (uid, amount, source, ref, note)
  values (p_uid, -p_amount, 'spend_shop', p_ref, p_note);

  return true;
end;
$$;

revoke all on function public.wallet_spend(uuid, integer, text, jsonb) from public;
revoke all on function public.wallet_spend(uuid, integer, text, jsonb) from anon, authenticated;
grant execute on function public.wallet_spend(uuid, integer, text, jsonb) to service_role;

-- -------------------------------------------------------------------
-- 八、被扣钱（扣到 0 为止）
-- -------------------------------------------------------------------
create or replace function public.wallet_debit(
  p_uid uuid,
  p_amount integer,
  p_source text,
  p_ref text,
  p_note jsonb
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  bal bigint;
  take integer;
  n integer;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'wallet_debit: amount must be positive';
  end if;

  -- 和 wallet_spend 同一把锁：同一个人的花钱和被扣排成一队
  perform pg_advisory_xact_lock(hashtext(p_uid::text));

  -- 这一笔已经记过（重试）：不再扣
  if exists (
    select 1 from public.wallet_entries
    where source = p_source and ref = p_ref
  ) then
    return 0;
  end if;

  select coalesce(sum(amount), 0) into bal
  from public.wallet_entries
  where uid = p_uid;

  -- 扣到 0 为止；余额万一是负的也不再往下扣
  take := least(p_amount, greatest(bal, 0));
  if take <= 0 then return 0; end if;

  insert into public.wallet_entries (uid, amount, source, ref, note)
  values (p_uid, -take, p_source, p_ref, p_note)
  on conflict (source, ref) do nothing;

  get diagnostics n = row_count;
  if n = 0 then
    return 0;
  end if;
  return take;
end;
$$;

revoke all on function public.wallet_debit(uuid, integer, text, text, jsonb) from public;
revoke all on function public.wallet_debit(uuid, integer, text, text, jsonb) from anon, authenticated;
grant execute on function public.wallet_debit(uuid, integer, text, text, jsonb) to service_role;

-- -------------------------------------------------------------------
-- 九、wallet-settle 往 errors 留言（015 没跑过就跳过）
-- -------------------------------------------------------------------
do $$
begin
  if to_regclass('public.errors') is not null then
    grant insert on public.errors to service_role;
  end if;
end $$;

-- -------------------------------------------------------------------
-- 十、买东西：扣钱和记「买了」在同一个事务里
--
-- 分成 wallet_spend + 再 insert owned_items 两次调用的话，中间一断
-- （函数超时、网络抖一下），钱扣了、东西没记上 —— 钱就这么丢了。
-- 所以 wallet-buy 只调这一个函数：
--
--   锁（和 wallet_spend / wallet_debit 同一把）
--   → 买过没有（owned_items）            买过了返回 'owned'，不扣
--   → 钱够不够                            不够返回 'money'，不写
--   → 扣钱那一行 + 已买那一行一起写        返回 'ok'
--
-- 两行要么一起在、要么一起不在。价钱、段位、球员是不是你的，
-- 由 wallet-buy 在调这个之前查（它读 shop_catalog，这里只管钱和清单）。
-- ref 是 <uid>:<itemId>:<playerId 或空>，撞上账本的 unique (source, ref)
-- 会报错回滚，不会悄悄记两遍。
-- -------------------------------------------------------------------
create or replace function public.wallet_buy(
  p_uid uuid,
  p_item text,
  p_player text,
  p_price integer,
  p_ref text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  bal bigint;
begin
  if p_price is null or p_price <= 0 then
    raise exception 'wallet_buy: price must be positive';
  end if;

  -- 同一个人的花钱、被扣、买东西排成一队
  perform pg_advisory_xact_lock(hashtext(p_uid::text));

  -- 办公室的东西 player_id 是空，所以用 is not distinct from（= 认不出空）
  if exists (
    select 1 from public.owned_items
    where uid = p_uid and item_id = p_item and player_id is not distinct from p_player
  ) then
    return 'owned';
  end if;

  select coalesce(sum(amount), 0) into bal
  from public.wallet_entries
  where uid = p_uid;

  if bal < p_price then
    return 'money';
  end if;

  insert into public.wallet_entries (uid, amount, source, ref, note)
  values (p_uid, -p_price, 'spend_shop', p_ref,
          jsonb_build_object('item', p_item, 'player', p_player));

  insert into public.owned_items (uid, item_id, player_id)
  values (p_uid, p_item, p_player);

  return 'ok';
end;
$$;

revoke all on function public.wallet_buy(uuid, text, text, integer, text) from public;
revoke all on function public.wallet_buy(uuid, text, text, integer, text) from anon, authenticated;
grant execute on function public.wallet_buy(uuid, text, text, integer, text) to service_role;

-- -------------------------------------------------------------------
-- 十一、办公室进账：佣金补差、可选的每月封顶，都在锁里算
--
-- office-earn 把办公室报上来的事件（已经挑掉认不出的）一次交进来。
-- 「先数、再写」要是分两次调用，办公室同时报两次就会各读一次旧的数、
-- 一起多付。所以一个函数做完：
--
--   锁（和花钱、被扣、买东西同一把）
--   → 这个人本月办公室进账一共多少（created_at >= p_month_start）
--   → 一件一件看：记过的跳过；封顶放得下就写一行；放不下算 capped、不写
--
-- 封顶 p_cap 是 null = 不封顶（老板的默认），不会有任何一件算 capped。
-- 设了数字：放不下的不写行（办公室每次都把全部的行报上来，下个月再报
-- 就能付），也不挡后面的：300 的放不下，后面 100 的可能还放得下。
--
-- 金额：p_amounts = { sale, convert, commission_pct }，和封顶一样是
-- office-earn 从 wallet_config 读好的。
--   · sale / convert：固定数，ref = <officeId>:<rowId>:<kind>，报几次都只付一次
--   · commission：事件带佣金金额（RM）amount。
--       目标币数 target = floor(amount × pct / 100)
--       已付 paid = 这个人这一行（ref 以 <officeId>:<rowId>:commission: 开头）
--                   的 office_commission 加起来
--       target > paid → 写一行 target - paid，ref = 前缀 || target（撞唯一键，
--                   同一个数重报不会再付）；target <= paid → 什么都不写
--       佣金是分几次收的，金额会涨：涨了只补差；降了不扣回
--     前缀不用 like（rowId 里的 % _ 会变成通配符），用 left(ref, 长度) = 前缀
--
-- 月初（马来西亚时间）由 office-earn 算好传进来。
-- 返回 { credited, capped }，都是金币数。
-- -------------------------------------------------------------------
create or replace function public.office_earn(
  p_uid uuid,
  p_office text,
  p_events jsonb,
  p_amounts jsonb,
  p_cap integer,
  p_month_start timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  used bigint;
  ev jsonb;
  kind text;
  row_id text;
  amt integer;
  target bigint;
  paid bigint;
  v_prefix text;
  v_source text;
  v_ref text;
  n integer;
  credited integer := 0;
  capped integer := 0;
begin
  -- 同一个人的花钱、被扣、买东西、办公室进账排成一队
  perform pg_advisory_xact_lock(hashtext(p_uid::text));

  select coalesce(sum(amount), 0) into used
  from public.wallet_entries
  where uid = p_uid and source in ('office_sale', 'office_convert', 'office_commission') and created_at >= p_month_start;

  for ev in select value from jsonb_array_elements(p_events) loop
    kind := ev->>'kind';
    row_id := ev->>'rowId';
    if kind is null or kind not in ('sale', 'convert', 'commission') then continue; end if;
    if row_id is null or row_id = '' then continue; end if;

    v_source := 'office_' || kind;

    if kind = 'commission' then
      -- 没有金额（或不是数字）的佣金事件不付
      if jsonb_typeof(ev->'amount') is distinct from 'number' then continue; end if;
      target := floor((ev->>'amount')::numeric * (p_amounts->>'commission_pct')::numeric / 100);
      v_prefix := p_office || ':' || row_id || ':commission:';
      select coalesce(sum(amount), 0) into paid
      from public.wallet_entries
      where uid = p_uid and source = v_source and left(ref, length(v_prefix)) = v_prefix;
      -- 金额没涨（或降了）：不补、不扣
      if target <= paid then continue; end if;
      amt := target - paid;
      v_ref := v_prefix || target;
    else
      amt := (p_amounts->>kind)::integer;
      v_ref := p_office || ':' || row_id || ':' || kind;
    end if;
    if amt is null or amt <= 0 then continue; end if;

    -- 记过了（以前报过，或者这一次里报了两遍）：不再付，也不算 capped
    if exists (
      select 1 from public.wallet_entries where source = v_source and ref = v_ref
    ) then
      continue;
    end if;

    if p_cap is not null and used + amt > p_cap then
      capped := capped + amt;
      continue;
    end if;

    insert into public.wallet_entries (uid, amount, source, ref, note)
    values (p_uid, amt, v_source, v_ref, jsonb_build_object('office', p_office, 'rowId', row_id))
    on conflict (source, ref) do nothing;

    get diagnostics n = row_count;
    if n > 0 then
      used := used + amt;
      credited := credited + amt;
    end if;
  end loop;

  return jsonb_build_object('credited', credited, 'capped', capped);
end;
$$;

revoke all on function public.office_earn(uuid, text, jsonb, jsonb, integer, timestamptz) from public;
revoke all on function public.office_earn(uuid, text, jsonb, jsonb, integer, timestamptz) from anon, authenticated;
grant execute on function public.office_earn(uuid, text, jsonb, jsonb, integer, timestamptz) to service_role;

-- -------------------------------------------------------------------
-- 十二、这几个 uid 里哪些真有账号（wallet-settle / 上线脚本用）
--
-- 球员的 ownerId 是群里任何一个成员都写得动的：账号注销了留下的旧 id、
-- 甚至不是 uuid 的乱码，都可能在那里。wallet_entries.uid 有外键指向
-- auth.users，一批里有一个不存在，整批 insert 就失败 —— 一个坏球员
-- 能让同一场的所有人都拿不到钱。所以写之前先问一句，只留真有的。
--
-- auth 不在 PostgREST 暴露的 schema 里，只能这样问。只有 service_role 能跑。
-- 参数是 uuid[]：不是 uuid 格式的字符串，调用方先自己挑掉（否则整个调用报错）。
-- -------------------------------------------------------------------
create or replace function public.wallet_known_users(p_uids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = public, auth
as $$
  select coalesce(array_agg(u.id), '{}'::uuid[])
  from auth.users u
  where u.id = any(p_uids)
$$;

revoke all on function public.wallet_known_users(uuid[]) from public;
revoke all on function public.wallet_known_users(uuid[]) from anon, authenticated;
grant execute on function public.wallet_known_users(uuid[]) to service_role;

-- -------------------------------------------------------------------
-- 十三、钱包开张了没有（App 读这个决定用不用钱包）
--
-- App 比服务端先上线也不能出事：服务端没准备好的时候（这个文件没跑、
-- 函数没部署、开户余额还没写），App 要是照钱包那一套走，每个人看到的
-- 都是 0 金币、而且买不了东西。所以 App 先问这一句：
--
--   true  = start_at 填了，**而且**上线脚本 --apply 已经把开户余额全写完
--           （它最后一步把 wallet_config.opened 改成 true）
--   false = 其余一切。App 照旧显示本地金币、走本地买，不叫结算 / 认领
--
-- wallet_config 客户端读不到，所以包成 security definer 函数，只回一个
-- 布尔值，别的规则数字一个都不露。登录没登录都能问（anon / authenticated）。
-- -------------------------------------------------------------------
create or replace function public.wallet_is_open()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value = 'true'::jsonb from public.wallet_config where key = 'opened'),
    false
  ) and coalesce(
    (select jsonb_typeof(value) in ('number', 'string') from public.wallet_config where key = 'start_at'),
    false
  )
$$;

revoke all on function public.wallet_is_open() from public;
grant execute on function public.wallet_is_open() to anon, authenticated, service_role;
