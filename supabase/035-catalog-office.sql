-- ===================================================================
-- 办公室商店的商品表（shop_catalog，app = 'office'）
--
-- 价钱是老板定的（想改就改这里，重跑一次就行）。
-- 办公室（客户电脑上的那个 app）的 3D 摆设用的就是这几个 id，
-- 别改 id，只改价钱。
--
-- 先跑 033-wallet.sql（建表），再跑这个。可以重复跑：
--   · 已经有的商品改成这里的价钱
--   · 从不删、也不下架这里没列的 —— owned_items 引用着它，买过的人照样拥有
--
-- 状态：还没在任何 Supabase 项目上跑过（和 033 一起上线）。
-- ===================================================================

insert into public.shop_catalog (item_id, app, price, min_level, active) values
  ('office.plant-small', 'office', 20, 0, true),
  ('office.plant-big', 'office', 200, 0, true),
  ('office.rug', 'office', 500, 0, true),
  ('office.beanbag', 'office', 1500, 0, true),
  ('office.neon', 'office', 3000, 0, true),
  ('office.vending', 'office', 8000, 0, true),
  ('office.trophy', 'office', 15000, 0, true),
  ('office.aquarium', 'office', 50000, 0, true),
  ('office.piano', 'office', 150000, 0, true),
  ('office.sports-car', 'office', 400000, 0, true),
  ('office.gold-statue', 'office', 1000000, 0, true),
  -- 整套设施：现在办公室里原有的区域，新客户要买才出现（老板 2026-12-01：基础办公室只有房间、桌子、椅子）
  ('office.pet.local-dog', 'office', 3000, 0, true),
  ('office.pet.pom', 'office', 6000, 0, true),
  ('office.set.kitchen', 'office', 5000, 0, true),
  ('office.set.reading', 'office', 10000, 0, true),
  ('office.set.lounge', 'office', 20000, 0, true),
  ('office.set.games', 'office', 30000, 0, true),
  ('office.set.gym', 'office', 40000, 0, true),
  ('office.set.snooker', 'office', 60000, 0, true),
  ('office.set.ktv', 'office', 80000, 0, true),
  ('office.set.court', 'office', 200000, 0, true),
  ('office.set.terrace', 'office', 300000, 0, true)
on conflict (item_id) do update set
  app = excluded.app,
  price = excluded.price,
  min_level = excluded.min_level,
  active = excluded.active;
