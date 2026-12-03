-- ===================================================================
-- 销售部：办公室成员 + 加入码 + 6 个座位 + 客户线索（leads）+ 事件 / 出勤 / 看号码记录
--
-- 在 Supabase 后台 SQL Editor 里整段贴进去跑一次。可以重复跑。
-- 运行顺序：先跑 033、034、035，再跑这个。需要 033 的 offices 表
-- （和 auth.users）。
--
-- 状态：这个文件**还没在任何 Supabase 项目上跑过**（本机只有静态检查，
-- tests/sales-sql.test.ts）。第一次上线前先在测试项目里贴一遍、
-- 再进正式项目。
--
-- -------------------------------------------------------------------
-- 一、谁能碰这些表
--
-- 客户端一张都碰不到：全部开 RLS、没有任何策略、表级权限也收掉
-- （revoke），只给 service_role。读写全走 Edge Function。
--
-- 二、三个原子函数（security definer，只有 service_role 能执行）
--
--   sales_claim  认领一条线索。先对这个 uid 拿事务级锁，同一个人
--                同时点两下会排队；数他手上自己领的（assigned = false，
--                组长分配的不算）有几条，到 p_max 就返回 'full'；
--                update 带 state = 'pool'，被别人抢先返回 'taken'
--   sales_sit    坐下。一个事务里先把这个人在任何办公室的旧座位删掉
--                （出勤记 'moved'），再插新座位；座位被占（主键冲突）
--                返回 'taken'，这时旧座位保持不动
--   sales_stand  站起来。删座位，关出勤
-- ===================================================================

-- -------------------------------------------------------------------
-- 一、办公室多两列：场景状态（访客看 AI 员工在忙还是闲）、旧版是否满、名字
-- -------------------------------------------------------------------
alter table public.offices
  add column if not exists scene_state jsonb,
  add column if not exists legacy_full boolean not null default false,
  add column if not exists name text not null default '';

-- -------------------------------------------------------------------
-- 二、成员和加入码
-- -------------------------------------------------------------------
create table if not exists public.office_members (
  office_id text not null references public.offices (id) on delete cascade,
  uid uuid not null references auth.users on delete cascade,
  display_name text not null,
  joined_at timestamptz default now(),
  removed_at timestamptz,
  primary key (office_id, uid)
);

alter table public.office_members enable row level security;
revoke all on public.office_members from anon, authenticated;
grant select, insert, update, delete on public.office_members to service_role;

create table if not exists public.office_join_codes (
  office_id text primary key references public.offices (id) on delete cascade,
  code_hash text not null unique,
  created_at timestamptz default now()
);

alter table public.office_join_codes enable row level security;
revoke all on public.office_join_codes from anon, authenticated;
grant select, insert, update, delete on public.office_join_codes to service_role;

-- -------------------------------------------------------------------
-- 三、座位（每个办公室 6 个；一个人同一时间只能坐一个）
-- -------------------------------------------------------------------
create table if not exists public.sales_seats (
  office_id text not null references public.offices (id) on delete cascade,
  seat smallint not null check (seat between 1 and 6),
  uid uuid not null unique,
  sat_at timestamptz not null,
  last_seen timestamptz not null,
  last_active timestamptz not null,
  primary key (office_id, seat)
);

-- 正在打电话：点了号码之后座位保留到这个时间（App 在后台没有心跳也不收）。
-- 回到 App 碰一下屏幕就清掉，回到平常的规则。后加的列，重跑也不出错。
alter table public.sales_seats add column if not exists call_until timestamptz;

alter table public.sales_seats enable row level security;
revoke all on public.sales_seats from anon, authenticated;
grant select, insert, update, delete on public.sales_seats to service_role;

-- -------------------------------------------------------------------
-- 四、线索
-- -------------------------------------------------------------------
create table if not exists public.sales_leads (
  id uuid primary key default gen_random_uuid(),
  office_id text not null references public.offices (id) on delete cascade,
  source text check (source in ('sheet', 'manual')),
  source_key text,
  -- 号码的哈希（认重复用）。90 天清资料时连它一起清成 null：唯一键允许很多个
  -- null，同一个人以后再填表就是一条新线索，不会被当成「已经认得」悄悄丢掉
  phone_hash text,
  name_enc text,
  phone_enc text,
  project text not null default '',
  received_at timestamptz not null,
  -- 最近一次进池子的时间（插入时、每次放回池时写）：池子里显示「等了多久」从这里算
  pooled_at timestamptz,
  state text not null default 'pool' check (state in ('pool', 'held', 'bin')),
  holder uuid,
  assigned boolean not null default false,
  result text check (result in ('npu', 'followup', 'appt', 'not_interested', 'others')),
  claimed_at timestamptz,
  result_at timestamptz,
  follow_on date,
  appt_at timestamptz,
  not_interested smallint not null default 0,
  last_touch timestamptz not null default now(),
  alerted_at timestamptz,
  purged boolean not null default false,
  unique (office_id, phone_hash),
  unique (office_id, source_key)
);

create index if not exists sales_leads_office_state_idx
  on public.sales_leads (office_id, state);

alter table public.sales_leads enable row level security;
revoke all on public.sales_leads from anon, authenticated;
grant select, insert, update, delete on public.sales_leads to service_role;

-- -------------------------------------------------------------------
-- 五、事件 / 出勤 / 看号码记录
--
-- sales_events.kind：claim, result, release, expired_claim, expired_npu,
-- expired_followup, assign, restore, add, bin, removed_member
-- -------------------------------------------------------------------
create table if not exists public.sales_events (
  id bigserial primary key,
  office_id text not null,
  lead_id uuid,
  uid uuid,
  kind text not null,
  result text,
  note text,
  at timestamptz not null default now()
);

alter table public.sales_events enable row level security;
revoke all on public.sales_events from anon, authenticated;
grant select, insert, update, delete on public.sales_events to service_role;
grant usage on sequence public.sales_events_id_seq to service_role;

create table if not exists public.sales_attendance (
  id bigserial primary key,
  office_id text not null,
  uid uuid not null,
  sat_at timestamptz not null,
  stood_at timestamptz,
  reason text
);

alter table public.sales_attendance enable row level security;
revoke all on public.sales_attendance from anon, authenticated;
grant select, insert, update, delete on public.sales_attendance to service_role;
grant usage on sequence public.sales_attendance_id_seq to service_role;

create table if not exists public.sales_phone_views (
  id bigserial primary key,
  office_id text not null,
  lead_id uuid not null,
  uid uuid not null,
  at timestamptz not null default now()
);

alter table public.sales_phone_views enable row level security;
revoke all on public.sales_phone_views from anon, authenticated;
grant select, insert, update, delete on public.sales_phone_views to service_role;
grant usage on sequence public.sales_phone_views_id_seq to service_role;

-- -------------------------------------------------------------------
-- 六、认领
-- -------------------------------------------------------------------
create or replace function public.sales_claim(
  p_uid uuid,
  p_office text,
  p_lead uuid,
  p_max int
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  n bigint;
  k integer;
begin
  -- 同一个人的认领排队；锁跟着事务走，提交或回滚自动放
  perform pg_advisory_xact_lock(hashtext('sales:' || p_uid::text));

  -- 手上自己领的（组长分配的 assigned = true 不算）
  select count(*) into n
  from public.sales_leads
  where office_id = p_office and holder = p_uid and state = 'held' and assigned = false;

  if n >= p_max then
    return 'full';
  end if;

  update public.sales_leads
  -- 清掉上一个持有人留下的东西：assigned 不清的话这条永远不算进 p_max；
  -- 旧的结果 / 跟进日 / 约见也不该跟着新持有人。alerted_at 不动：它是
  -- 「在池里太久」的提醒，这条线索已经离开池了
  set state = 'held', holder = p_uid, claimed_at = now(), last_touch = now(),
      assigned = false, result = null, result_at = null, follow_on = null, appt_at = null
  where id = p_lead and office_id = p_office and state = 'pool';

  get diagnostics k = row_count;
  if k = 0 then
    return 'taken';
  end if;

  insert into public.sales_events (office_id, lead_id, uid, kind)
  values (p_office, p_lead, p_uid, 'claim');

  return 'ok';
end;
$$;

revoke all on function public.sales_claim(uuid, text, uuid, integer) from public;
revoke all on function public.sales_claim(uuid, text, uuid, integer) from anon, authenticated;
grant execute on function public.sales_claim(uuid, text, uuid, integer) to service_role;

-- -------------------------------------------------------------------
-- 七、坐下
--
-- 删旧座位、关旧出勤、插新座位、开新出勤都在同一个 begin 块里：
-- 目标座位被占时 unique_violation 把整块回滚，旧座位不会白白丢掉。
-- -------------------------------------------------------------------
create or replace function public.sales_sit(
  p_uid uuid,
  p_office text,
  p_seat int
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('sales:' || p_uid::text));

  begin
    delete from public.sales_seats where uid = p_uid;

    update public.sales_attendance
    set stood_at = now(), reason = 'moved'
    where uid = p_uid and stood_at is null;

    insert into public.sales_seats (office_id, seat, uid, sat_at, last_seen, last_active)
    values (p_office, p_seat, p_uid, now(), now(), now());

    insert into public.sales_attendance (office_id, uid, sat_at)
    values (p_office, p_uid, now());
  -- 两个人互换座位会互相等对方没提交的删除 → 死锁（40P01）；
  -- 当作 'taken'，回滚后各自保留旧座位
  exception when unique_violation or deadlock_detected then return 'taken';
  end;

  return 'ok';
end;
$$;

revoke all on function public.sales_sit(uuid, text, integer) from public;
revoke all on function public.sales_sit(uuid, text, integer) from anon, authenticated;
grant execute on function public.sales_sit(uuid, text, integer) to service_role;

-- -------------------------------------------------------------------
-- 八、站起来
-- -------------------------------------------------------------------
create or replace function public.sales_stand(
  p_uid uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('sales:' || p_uid::text));

  delete from public.sales_seats where uid = p_uid;

  update public.sales_attendance
  set stood_at = now(), reason = p_reason
  where uid = p_uid and stood_at is null;
end;
$$;

revoke all on function public.sales_stand(uuid, text) from public;
revoke all on function public.sales_stand(uuid, text) from anon, authenticated;
grant execute on function public.sales_stand(uuid, text) to service_role;
