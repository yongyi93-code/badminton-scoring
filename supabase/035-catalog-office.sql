-- ===================================================================
-- 办公室商店的商品表（shop_catalog，app = 'office'）
--
-- 价钱是**提议**，等老板确认了再改（改这里，重跑一次就行）。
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
  ('office.plant-big', 'office', 90, 0, true),
  ('office.rug', 'office', 120, 0, true),
  ('office.neon', 'office', 240, 0, true),
  ('office.trophy', 'office', 300, 0, true),
  ('office.beanbag', 'office', 180, 0, true),
  ('office.vending', 'office', 360, 0, true),
  ('office.aquarium', 'office', 600, 0, true),
  ('office.piano', 'office', 900, 0, true)
on conflict (item_id) do update set
  app = excluded.app,
  price = excluded.price,
  min_level = excluded.min_level,
  active = excluded.active;
