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
--   rally_match        <matchId>:<playerId>，作废是 …:void，恢复是 …:unvoid
--   opening_balance    opening:<playerId>
--   office_sale / office_convert / office_commission   办公室那边的事件
--   spend_shop         买东西（由 wallet_spend 写）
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
insert into public.wallet_config (key, value) values
  ('start_at', 'null'::jsonb),
  ('office_sale', '300'::jsonb),
  ('office_convert', '150'::jsonb),
  ('office_commission', '300'::jsonb),
  ('office_monthly_cap', '3000'::jsonb)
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
