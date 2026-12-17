-- ===================================================================
-- 附近球场：大家一起维护的公开球场目录
--
-- 在 Supabase 后台 SQL Editor 里整段贴进去跑一次。可以重复跑。
--
-- -------------------------------------------------------------------
-- 为什么不是 records 里那个 venue
--
-- venue 是「这个球群自己给常去的馆记的地址」，按球群隔离，别的群
-- 看不到。这张表要回答的是另一个问题：「我附近有哪些羽球场」——
-- 跨球群、谁都看得到，人在球场里拍照、打 GPS 交上来。
--
-- 只放能公开的东西：馆名、地址、坐标、照片、几片场、地板、收费、设施。
-- 谁交的只存账号 id，界面上不显示是谁。
--
-- -------------------------------------------------------------------
-- 谁能干什么
--
--   看      登录的人都看得到（和公开球局同一档）
--   交      登录的人都能交，交了马上公开（不走审核）
--   改、删  交的人自己，或者管理员（乱交的、重复的由管理员清掉）
--
-- -------------------------------------------------------------------
-- 照片
--
-- 存在公开桶 court-photos 里，路径 <uid>/<随机>.webp —— 只能往自己的
-- 文件夹里传、只能删自己的（管理员可以删任何人的，清乱交的球场时用）。
-- 一个球场最多 3 张，客户端压到长边 1280、webp，桶上限 1 MB。
-- ===================================================================

begin;

create table if not exists public.courts (
  id uuid primary key default gen_random_uuid(),

  /* 交的人。删号时留着球场（大家还要用），只把这一栏清空 */
  created_by uuid default auth.uid() references auth.users(id) on delete set null,

  name text not null check (char_length(trim(name)) between 1 and 80),
  address text check (address is null or char_length(address) <= 200),
  /* 州 id（和 src/lib/region.ts 同一套）。认不出就是空 */
  state text check (state is null or char_length(state) <= 40),

  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),

  /* 几片场 */
  court_count integer check (court_count is null or court_count between 1 and 60),
  /* 地板：wood 木地板 / pvc 胶地 / cement 水泥 / other */
  floor text check (floor is null or floor in ('wood', 'pvc', 'cement', 'other')),
  /* 收费：free 免费 / pay 按时收费 / members 会员制 */
  access text check (access is null or access in ('free', 'pay', 'members')),
  /* 设施：aircon / parking / toilet / shower / shop / water / lights …… */
  facilities text[] not null default '{}' check (cardinality(facilities) <= 12),
  /* Storage 里的路径，最多 3 张 */
  photos text[] not null default '{}' check (cardinality(photos) <= 3),
  note text check (note is null or char_length(note) <= 200),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

/* 按范围搜：先用经纬度框出一个方块，再在客户端算精确距离 */
create index if not exists courts_lat_lng on public.courts (lat, lng);

alter table public.courts enable row level security;

/* RLS 和 GRANT 是两道门，都得开 */
grant select, insert, update, delete on public.courts to authenticated;

/* 盖时间；交的人是谁，交了就定死 */
create or replace function public.guard_court() returns trigger
language plpgsql as $fn$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  return new;
end
$fn$;

drop trigger if exists courts_guard on public.courts;
create trigger courts_guard
  before insert or update on public.courts
  for each row execute function public.guard_court();

drop policy if exists "球场登录就看得到" on public.courts;
create policy "球场登录就看得到"
  on public.courts for select to authenticated
  using (true);

drop policy if exists "以自己的名义交球场" on public.courts;
create policy "以自己的名义交球场"
  on public.courts for insert to authenticated
  with check (created_by = auth.uid());

drop policy if exists "交的人或管理员能改" on public.courts;
create policy "交的人或管理员能改"
  on public.courts for update to authenticated
  using (created_by = auth.uid() or public.is_admin(auth.uid()))
  with check (created_by = auth.uid() or public.is_admin(auth.uid()));

drop policy if exists "交的人或管理员能删" on public.courts;
create policy "交的人或管理员能删"
  on public.courts for delete to authenticated
  using (created_by = auth.uid() or public.is_admin(auth.uid()));

-- ===================================================================
-- 照片桶
-- ===================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('court-photos', 'court-photos', true, 1024 * 1024, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "球场照片只能传进自己的文件夹" on storage.objects;
create policy "球场照片只能传进自己的文件夹"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'court-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
    and array_length(storage.foldername(name), 1) = 1
  );

drop policy if exists "球场照片自己或管理员能删" on storage.objects;
create policy "球场照片自己或管理员能删"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'court-photos'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin(auth.uid()))
  );

commit;

-- ===================================================================
-- 自检（可以单独跑）：应该看到 4 条表策略、1 个触发器、桶是公开的
-- ===================================================================
-- select policyname, cmd from pg_policies where tablename = 'courts';
-- select tgname from pg_trigger where tgrelid = 'public.courts'::regclass and not tgisinternal;
-- select id, public, file_size_limit from storage.buckets where id = 'court-photos';
