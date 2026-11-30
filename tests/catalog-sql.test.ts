import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SHOP_ITEMS } from '@/lib/avatar'
import { DRESS_ITEMS } from '@/lib/dressup'
import { catalogSql } from '../scripts/catalog-sql'

/*
 * supabase/034-catalog-rally.sql 是从代码里的价目表生成的。
 *
 * 服务端（wallet-buy）只认 shop_catalog 里的价钱和段位门槛，
 * App 显示的是 SHOP_ITEMS / DRESS_ITEMS 里的 —— 两边对不上，
 * 就是「界面写 90、实际扣 240」或者「界面说能买、服务端说不行」。
 * 所以钉住：提交进去的那份 SQL 就是现在这份价目表生成出来的。
 */

const file = readFileSync('supabase/034-catalog-rally.sql', 'utf8')
const ALL = [...SHOP_ITEMS, ...DRESS_ITEMS]

describe('034-catalog-rally.sql', () => {
  it('提交的文件就是现在的价目表生成的（改了价钱要重新生成）', () => {
    expect(file).toBe(catalogSql(ALL))
  })

  it('两张表里没有重复的 id', () => {
    expect(new Set(ALL.map((i) => i.id)).size).toBe(ALL.length)
  })

  it('白送的（价格 0）不进商品表', () => {
    const free = ALL.filter((i) => i.price === 0)
    expect(free.length).toBeGreaterThan(0)
    for (const i of free) expect(file, i.id).not.toContain(`('${i.id}',`)
  })

  it('每一件要钱的都在，价钱和门槛照抄', () => {
    const priced = ALL.filter((i) => i.price > 0)
    expect(priced.length).toBeGreaterThan(0)
    for (const i of priced) {
      expect(file, i.id).toContain(`('${i.id}', 'rally', ${i.price}, ${i.minLevel}, true)`)
    }
  })

  it('能重复跑：撞上已有的就改成新价钱', () => {
    expect(file).toMatch(
      /on conflict \(item_id\) do update set\s+app = excluded\.app,\s+price = excluded\.price,\s+min_level = excluded\.min_level,\s+active = excluded\.active/,
    )
  })

  it('代码里删掉的 RALLY 商品：下架，不删（已买清单还引用着它）', () => {
    expect(file).toMatch(/update public\.shop_catalog set active = false\s+where app = 'rally' and item_id not in \(/)
    expect(file).not.toMatch(/delete from/i)
  })
})
