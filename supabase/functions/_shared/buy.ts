/* ------------------------------------------------------------------ *
 * 买一件东西：从钱包里扣，记进已买清单
 *
 * wallet-buy 用它买 RALLY 商店的东西；办公室那边的函数也用它
 * （app = 'office'，playerId 是 null）。返回的就是要回给手机的 Response：
 *
 *   200 { balance }            买到了，balance 是买完的余额
 *   402 { error: 'money' }     钱不够
 *   403 { error: 'level' }     这个球员的段位不够
 *   403 { error: 'not-yours' } 不是你的球员（或者 RALLY 的东西没说给谁买）
 *   404 { error: 'item' }      没有这件，或者已经下架
 *   409 { error: 'owned' }     已经有了
 *
 * -------------------------------------------------------------------
 * 什么都不信请求体
 *
 * 价钱和段位门槛从 shop_catalog 读，不从手机传上来；段位是回数据库
 * 把这个球员所在的群的比赛重放一遍算出来的（和 wallet-settle 同一份
 * 规矩，_shared/coins.ts）。球员是不是你的，看球员记录里的 ownerId。
 *
 * -------------------------------------------------------------------
 * 钱和清单一起写
 *
 * 真正扣钱的是 033 的 wallet_buy：一把锁里查「买过没有」「钱够不够」，
 * 再把扣钱那一行和已买那一行一起写 —— 中间断了也不会钱扣了东西没有。
 * 同一个人同时点两件、钱只够一件，那把锁让它们排队，后一件拿到 'money'。
 *
 * 买完再往这个球员的角色档案（records 里 kind = avatar）的 owned 里
 * 加上这一件，现有的换装页才认得。这一下在扣钱**之后**，写不上也
 * 不退钱：东西已经在 owned_items 里了，App 两边都认。只留一条 errors。
 * ------------------------------------------------------------------ */

import { levelIndexOf, replayMatches } from './coins.ts'
import { clubMatches, describe, getAdmin, json, logError, type Admin } from './admin.ts'

type CatalogRow = {
  item_id: string
  app: 'rally' | 'office'
  price: number
  min_level: number
  active: boolean
}

type PlayerRow = { club_id: string | null; data: { ownerId?: string | null } | null }
type AvatarData = { owned?: unknown } & Record<string, unknown>

const ROUTE = 'wallet-buy'

const ownedList = (d: AvatarData | null | undefined): string[] =>
  Array.isArray(d?.owned) ? (d.owned as unknown[]).filter((x): x is string => typeof x === 'string') : []

/**
 * 这个球员的角色。只认和球员**同一个群**的那一行：别的群的人可以先建一个
 * 同 id 的「角色」（球员还没有角色的时候），不按群挡的话，衣柜里写什么
 * 都由他说了算（谎报「已经有了」让人买不了），买到的东西也写进他那一行。
 */
async function readAvatar(admin: Admin, playerId: string, clubId: string | null): Promise<AvatarData | null> {
  if (!clubId) return null
  const { data, error } = await admin
    .from('records')
    .select('data')
    .eq('kind', 'avatar')
    .eq('id', playerId)
    .eq('club_id', clubId)
    .maybeSingle()
  if (error) throw new Error(`读角色失败：${error.message}`)
  return ((data as { data?: AvatarData } | null)?.data ?? null)
}

/**
 * 往角色衣柜里加上这一件。钱已经扣了，所以这里**从不往外抛**：
 * 出什么事都只留一条 errors。没有角色档案就不写（App 那边买完会自己加上）。
 */
async function addToAvatar(
  admin: Admin,
  uid: string,
  playerId: string,
  clubId: string | null,
  itemId: string,
) {
  try {
    /* 重新读一遍：扣钱那会儿手机可能刚推上来一份新的 */
    const data = await readAvatar(admin, playerId, clubId)
    if (!data) return
    const owned = ownedList(data)
    if (owned.includes(itemId)) return
    const { error } = await admin
      .from('records')
      .update({ data: { ...data, owned: [...owned, itemId] } })
      .eq('kind', 'avatar')
      .eq('id', playerId)
      .eq('club_id', clubId as string)
    if (error) throw new Error(error.message)
  } catch (e) {
    await logError(
      admin,
      uid,
      ROUTE,
      `wallet-buy:avatar:${playerId}`,
      `wallet-buy: ${itemId} 已经扣钱记进 owned_items，但没写进 ${playerId} 的角色衣柜：${describe(e)}`,
    )
  }
}

/** 买完的余额。读不到就是 null（App 自己会再刷新一次），不能因此说没买成 */
async function balanceOf(admin: Admin, uid: string): Promise<number | null> {
  const { data, error } = await admin
    .from('wallet_balances')
    .select('balance')
    .eq('uid', uid)
    .maybeSingle()
  if (error) return null
  return Number((data as { balance?: number } | null)?.balance ?? 0)
}

export async function buyFor(
  uid: string,
  itemId: string,
  playerId: string | null,
): Promise<Response> {
  try {
    const admin = await getAdmin()

    const { data: found, error: cErr } = await admin
      .from('shop_catalog')
      .select('item_id, app, price, min_level, active')
      .eq('item_id', itemId)
      .maybeSingle()
    if (cErr) throw new Error(`读商品表失败：${cErr.message}`)
    const item = found as CatalogRow | null
    /* 白送的（价格 0）不在商品表里；万一有人手填了 0，也不走扣钱 */
    if (!item || !item.active || !(item.price > 0)) return json({ error: 'item' }, 404)

    /* 办公室的东西是整个账号的，不挂在球员上 */
    const pid = item.app === 'rally' ? playerId : null
    let clubId: string | null = null

    if (item.app === 'rally') {
      if (!pid) return json({ error: 'not-yours' }, 403)
      const { data: p, error: pErr } = await admin
        .from('records')
        .select('club_id, data')
        .eq('kind', 'player')
        .eq('id', pid)
        .eq('deleted', false)
        .maybeSingle()
      if (pErr) throw new Error(`读球员失败：${pErr.message}`)
      const player = p as PlayerRow | null
      if (!player || player.data?.ownerId !== uid) return json({ error: 'not-yours' }, 403)
      clubId = player.club_id

      /*
       * 钱包上线之前用本地金币买的，只记在角色衣柜里、不在 owned_items ——
       * 这种也算已经有了，不能再收一次钱
       */
      if (ownedList(await readAvatar(admin, pid, clubId)).includes(itemId)) {
        return json({ error: 'owned' }, 409)
      }

      if (item.min_level > 0) {
        const matches = player.club_id ? await clubMatches(admin, player.club_id) : []
        const mmr = replayMatches(matches).progress.get(pid)?.mmr ?? 0
        if (levelIndexOf(mmr) < item.min_level) return json({ error: 'level' }, 403)
      }
    }

    const { data: res, error: bErr } = await admin.rpc('wallet_buy', {
      p_uid: uid,
      p_item: itemId,
      p_player: pid,
      p_price: item.price,
      p_ref: `${uid}:${itemId}:${pid ?? ''}`,
    })
    if (bErr) throw new Error(`扣钱失败：${bErr.message}`)
    if (res === 'owned') return json({ error: 'owned' }, 409)
    if (res === 'money') return json({ error: 'money' }, 402)
    if (res !== 'ok') throw new Error(`wallet_buy 回了认不出的结果：${JSON.stringify(res)}`)

    /* 到这里钱已经扣了：下面两步出什么事都不能变成「没买成」 */
    if (pid) await addToAvatar(admin, uid, pid, clubId, itemId)
    console.log('买到:', uid, itemId, pid ?? '')
    return json({ balance: await balanceOf(admin, uid) }, 200)
  } catch (e) {
    /* 详细的原因只进日志，不回给手机 */
    console.error('买东西炸了:', describe(e))
    return json({ error: 'server' }, 500)
  }
}
