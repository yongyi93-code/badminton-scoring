/* ------------------------------------------------------------------ *
 * 从 App 的价目表生成 supabase/034-catalog-rally.sql
 *
 *   node scripts/catalog-sql.ts > supabase/034-catalog-rally.sql
 *
 * （Node 22.18+ 直接跑 .ts，不用装 tsx。）
 *
 * 价钱和段位门槛只在代码里写一份（src/lib/avatar.ts 的 SHOP_ITEMS、
 * src/lib/dressup.ts 的 DRESS_ITEMS）。服务端扣钱认的是 shop_catalog，
 * 所以改了价钱就跑一遍这个、把生成的 SQL 贴进 Supabase 再跑一遍。
 * tests/catalog-sql.test.ts 会盯着提交进去的那份是不是最新的。
 *
 * 那两个文件要走 Vite 才载得进来（`@/` 别名、import.meta.glob 的素材），
 * 所以下面借 Vite 的 ssrLoadModule 载它们，不起服务器、不读 vite.config。
 * ------------------------------------------------------------------ */

import { fileURLToPath } from 'node:url'

export type CatalogItem = { id: string; price: number; minLevel: number }

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`

/** 价目表 → SQL。白送的（价格 0）不进商品表：它们开局就送，不用买 */
export function catalogSql(items: CatalogItem[]): string {
  const sold = items.filter((i) => i.price > 0)
  const values = sold
    .map((i) => `  (${quote(i.id)}, 'rally', ${i.price}, ${i.minLevel}, true)`)
    .join(',\n')
  const ids = sold.map((i) => `  ${quote(i.id)}`).join(',\n')
  return `-- ===================================================================
-- RALLY 商店的商品表（shop_catalog）
--
-- **生成的文件，别手改。** 改价钱去改 src/lib/avatar.ts / src/lib/dressup.ts，
-- 然后：node scripts/catalog-sql.ts > supabase/034-catalog-rally.sql
--
-- 先跑 033-wallet.sql（建表），再跑这个。可以重复跑：
--   · 已经有的商品改成这里的价钱和门槛
--   · 代码里删掉了的 RALLY 商品下架（active = false），不删 ——
--     owned_items 还引用着它，买过的人照样拥有
--   · 白送的（价格 0）不在这里，开局就送，不用买
--
-- 状态：还没在任何 Supabase 项目上跑过（和 033 一起上线）。
-- ===================================================================

insert into public.shop_catalog (item_id, app, price, min_level, active) values
${values}
on conflict (item_id) do update set
  app = excluded.app,
  price = excluded.price,
  min_level = excluded.min_level,
  active = excluded.active;

update public.shop_catalog set active = false
where app = 'rally' and item_id not in (
${ids}
);
`
}

async function main() {
  const { createServer } = await import('vite')
  const root = fileURLToPath(new URL('..', import.meta.url))
  const vite = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    resolve: { alias: { '@': `${root}src` } },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    const avatar = await vite.ssrLoadModule('/src/lib/avatar.ts')
    const dressup = await vite.ssrLoadModule('/src/lib/dressup.ts')
    const items = [...avatar.SHOP_ITEMS, ...dressup.DRESS_ITEMS] as CatalogItem[]
    process.stdout.write(catalogSql(items))
  } finally {
    await vite.close()
  }
}

/* 直接跑才生成；测试 import 它只拿 catalogSql */
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
