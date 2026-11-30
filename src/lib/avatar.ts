import { pick } from './i18n'
import {
  LEVEL_MINS,
  balanceOf,
  levelIndexOf,
  replayMatches as replayShared,
  type MatchOutcome,
  type Progress as SharedProgress,
} from '../../supabase/functions/_shared/coins'
import {
  DRESS_ITEMS,
  DRESS_SLOTS,
  dressId,
  dressItemsFor,
  dressStartersFor,
  dressUpFor,
} from './dressup'
import type { Match } from '@/types'

/* ------------------------------------------------------------------ *
 * 角色养成
 *
 * 目的很单纯：让人多一个想赢的理由。赢球拿金币，金币换装备把自己打扮帅。
 *
 * 设计上最要紧的一条：金币和 MMR「赚了多少」不落库，
 * 永远从比赛记录实时算出来 —— 和排行榜同一个口径，
 * 删掉一场比赛立刻跟着变，不会出现「战绩改了但积分没改」这种对不上的账。
 * 落库的只有「花掉了多少」和「买了什么」，这两个没法从比赛推导。
 * ------------------------------------------------------------------ */

/*
 * 赢一场加多少 MMR、赢一场拿多少金币（为什么是三倍于 MMR、改了要回去
 * 重排商店价目）、输一场扣多少 MMR —— 这三个数连同它们的说明都在
 * supabase/functions/_shared/coins.ts：服务端算钱用的是同一份。
 */
export { WIN_POINTS, WIN_COINS, LOSS_POINTS } from '../../supabase/functions/_shared/coins'

/** 角色性别，只此两种 */
export type AvatarSex = 'm' | 'f'

export const AVATAR_SEXES: { sex: AvatarSex; label: [string, string] }[] = [
  { sex: 'm', label: ['男', 'Male'] },
  { sex: 'f', label: ['女', 'Female'] },
]

/** 肤色档位，免费换，不进商店 */
export const SKIN_TONES = ['#f6dcc0', '#e8bb96', '#c68a63', '#8d5a3b'] as const

/**
 * 装备槽位，一个槽位同时只能穿一件。
 *
 * 前三个是画在人身上的，换了立绘图片就没法再单独换（图片是一整张画好的人）；
 * 后三个是画在人周围的另外几层 —— 背景衬在后面、头像框套在外面、
 * 称号写在名字旁边 —— 两种画法都能用，也是有立绘之后金币唯一的去处。
 */
export type AvatarSlot =
  | 'hair'
  | 'outfit'
  | 'weapon'
  | 'background'
  | 'frame'
  | 'title'
  // 分层换装的四件，见 lib/dressup.ts。有那套素材时用这四个，
  // 上面的 hair/outfit/weapon 就收起来 —— 两套画法不能同时上身。
  | 'top'
  | 'bottom'
  | 'shoes'
  | 'racket'

export const SLOT_LABELS: Record<AvatarSlot, [string, string]> = {
  hair: ['发型', 'Hair'],
  outfit: ['战服', 'Outfit'],
  weapon: ['武器', 'Racket'],
  background: ['背景', 'Background'],
  frame: ['头像框', 'Frame'],
  title: ['称号', 'Title'],
  top: ['上衣', 'Top'],
  bottom: ['下装', 'Bottom'],
  shoes: ['球鞋', 'Shoes'],
  racket: ['球拍', 'Racket'],
}

/**
 * 商品名，按当前语言取。
 *
 * 名字存的是两元组，取的时候才挑 —— 组件只要自己调过 useT()，
 * 切语言时会重渲染，这里也就跟着出新的语言。
 */
export const itemName = (item: Pick<ShopItem, 'name'>) => pick(...item.name)

/** 槽位展示顺序 */
export const SLOT_ORDER: AvatarSlot[] = [
  'top',
  'bottom',
  'shoes',
  'racket',
  'hair',
  'outfit',
  'weapon',
  'background',
  'frame',
  'title',
]

export type ShopItem = {
  id: string
  /**
   * [中文, English]。存成两元组而不是在这里就 pick() 定死 ——
   * 这张表是模块级常量，求值发生在 initLang() 之前，
   * 当场 pick 会把语言冻在默认值上，之后切语言也不会变。
   */
  name: [string, string]
  slot: AvatarSlot
  price: number
  /** 需要达到的段位下标，0 = 无门槛 */
  minLevel: number
  /** 只有某个性别能用；不填就是两边通用 */
  sex?: AvatarSex
}

/**
 * 商店目录。
 *
 * 定价的单位是「要赢几场」，不是金币 —— 金币那个数字本身没有意义，
 * 有意义的是「这件东西要打多久才买得到」。所以每一档都是先定场数
 * 再乘 WIN_COINS（30）得出来的，下面每一组后面标着场数。
 *
 * 这三类（背景／头像框／称号）画在人的外面，是分层换装之外的另一条
 * 线：衣服买到顶的人，金币还有地方花。头像框最贵 —— 它出现在
 * 排行榜每一行上，是最显摆的一样。
 *
 * 段位门槛摊开到八段，每升一段都至少解锁一件新东西 ——
 * 升段本身要有看得见的奖励，不然中间几段爬起来没盼头。
 * 越靠后的段位配越贵的货，价格和段位一起卡，不会攒够钱就一步到位。
 *
 * 发型分男女：同一个名字在男女身上是两种画法，所以标了 sex；
 * 战服和武器男女通用，省一半工作量也省一半商店条目。
 */
export const SHOP_ITEMS: ShopItem[] = [
  /* 发型／战服／武器只在没有分层换装素材的性别那边出现（见 shopFor）*/
  // 发型 —— 男
  { id: 'm-short', name: ['利落短发', 'Cropped Hair'], slot: 'hair', price: 0, minLevel: 0, sex: 'm' },
  { id: 'm-spiky', name: ['刺猬头', 'Spiky Hair'], slot: 'hair', price: 90, minLevel: 0, sex: 'm' },
  { id: 'm-wolf', name: ['狼尾', 'Wolf Cut'], slot: 'hair', price: 240, minLevel: 2, sex: 'm' },
  { id: 'm-silver', name: ['银发', 'Silver Hair'], slot: 'hair', price: 900, minLevel: 6, sex: 'm' },
  // 发型 —— 女
  { id: 'f-bob', name: ['齐耳短发', 'Bob Cut'], slot: 'hair', price: 0, minLevel: 0, sex: 'f' },
  { id: 'f-twin', name: ['双马尾', 'Twin Tails'], slot: 'hair', price: 90, minLevel: 0, sex: 'f' },
  { id: 'f-long', name: ['黑长直', 'Long Straight'], slot: 'hair', price: 240, minLevel: 2, sex: 'f' },
  { id: 'f-wavy', name: ['金色大波浪', 'Golden Waves'], slot: 'hair', price: 900, minLevel: 6, sex: 'f' },
  /*
   * 战服是一条羽球的成长线，不是奇幻装备：
   * 白队服 → 蓝黑队服 → 无袖精英 → 全黑高手 → 金翼传奇。
   * 越往后越像「真的很能打的人」，最后一档加翅膀和金光。
   */
  { id: 'tee', name: ['新手队服', 'Starter Kit'], slot: 'outfit', price: 0, minLevel: 0 },
  { id: 'jersey', name: ['进阶队服', 'Club Jersey'], slot: 'outfit', price: 90, minLevel: 0 },
  { id: 'elite', name: ['精英战袍', 'Elite Kit'], slot: 'outfit', price: 240, minLevel: 1 },
  { id: 'pro', name: ['高手战衣', 'Pro Kit'], slot: 'outfit', price: 600, minLevel: 4 },
  { id: 'legend', name: ['传奇金翼', 'Legendary Wings'], slot: 'outfit', price: 1200, minLevel: 7 },
  /* 武器全是球拍 —— 这是羽球 App，手里拿剑说不过去 */
  { id: 'racket', name: ['入门球拍', 'Starter Racket'], slot: 'weapon', price: 0, minLevel: 0 },
  { id: 'racket-blue', name: ['碳素拍', 'Carbon Racket'], slot: 'weapon', price: 90, minLevel: 0 },
  { id: 'racket-pro', name: ['竞速拍', 'Speed Racket'], slot: 'weapon', price: 300, minLevel: 3 },
  { id: 'racket-gold', name: ['金标拍', 'Gold Label Racket'], slot: 'weapon', price: 750, minLevel: 5 },
  { id: 'racket-legend', name: ['传奇战拍', 'Legendary Racket'], slot: 'weapon', price: 1500, minLevel: 7 },
  /*
   * 下面三类画在人的外面，不动人本身 ——
   * 所以换成立绘图片之后，金币还有地方花，赢球还是有奔头。
   */
  // 背景：衬在人后面。要赢 7 / 18 / 35 / 55 / 70 场
  { id: 'court', name: ['球场', 'Court'], slot: 'background', price: 210, minLevel: 0 },
  { id: 'night', name: ['夜场灯光', 'Night Lights'], slot: 'background', price: 540, minLevel: 2 },
  { id: 'podium', name: ['领奖台', 'Podium'], slot: 'background', price: 1050, minLevel: 4 },
  { id: 'final', name: ['决赛主场', 'Finals Arena'], slot: 'background', price: 1650, minLevel: 6 },
  { id: 'galaxy', name: ['星空', 'Starfield'], slot: 'background', price: 2100, minLevel: 7 },
  // 头像框：排行榜上一眼就看得见，最适合显摆，所以这一列最贵。
  // 要赢 5 / 15 / 30 / 50 / 80 场 —— 王冠框是整个商店最贵的一件
  { id: 'ring-steel', name: ['钢圈', 'Steel Ring'], slot: 'frame', price: 150, minLevel: 0 },
  { id: 'ring-jade', name: ['翠环', 'Jade Ring'], slot: 'frame', price: 450, minLevel: 2 },
  { id: 'ring-gold', name: ['金边', 'Gold Rim'], slot: 'frame', price: 900, minLevel: 4 },
  { id: 'ring-flame', name: ['烈焰环', 'Flame Ring'], slot: 'frame', price: 1500, minLevel: 6 },
  { id: 'ring-crown', name: ['王冠框', 'Crown Frame'], slot: 'frame', price: 2400, minLevel: 7 },
  // 称号：写在名字旁边的一行小字。要赢 3 / 10 / 20 / 40 / 70 场
  { id: 'title-newbie', name: ['初入球场', 'Newcomer'], slot: 'title', price: 90, minLevel: 0 },
  { id: 'title-grinder', name: ['球场劳模', 'Court Regular'], slot: 'title', price: 300, minLevel: 1 },
  { id: 'title-upset', name: ['爆冷专家', 'Giant Killer'], slot: 'title', price: 600, minLevel: 3 },
  { id: 'title-streak', name: ['连胜王', 'Streak King'], slot: 'title', price: 1200, minLevel: 5 },
  { id: 'title-king', name: ['无可匹敌', 'Untouchable'], slot: 'title', price: 2100, minLevel: 7 },
]

/** 画在人身上的老三样。有分层换装素材时它们下架，换成四个新槽位 */
const BODY_SLOTS: AvatarSlot[] = ['hair', 'outfit', 'weapon']

/**
 * 某个性别能买到的东西。
 *
 * 有分层换装素材的性别走上衣／下装／球鞋／球拍这四个槽位；
 * 没有的还是老的发型／战服／武器。两套不能混着卖 ——
 * 混着卖就会出现「买了战服但身上是分层立绘，看不到变化」。
 * 背景／头像框／称号画在人外面，两边都有。
 */
export const shopFor = (sex: AvatarSex): ShopItem[] => {
  const mine = SHOP_ITEMS.filter((i) => !i.sex || i.sex === sex)
  if (!dressUpFor(sex)) return mine
  return [...dressItemsFor(sex), ...mine.filter((i) => !BODY_SLOTS.includes(i.slot))]
}

/** 开局白送的那几件，价格为 0 —— 新号一进来就有得穿，不至于光着 */
export const STARTER_IDS = SHOP_ITEMS.filter((i) => i.price === 0).map((i) => i.id)

const ALL_ITEMS = [...SHOP_ITEMS, ...DRESS_ITEMS]

export const itemById = (id: string): ShopItem | undefined =>
  ALL_ITEMS.find((i) => i.id === id)

/**
 * 装备线从奇幻改成羽球时，轻甲／骑士铠／暗影战衣和那几把刀剑都换掉了。
 * 已经买过的人身上会留着一批不存在的 id，画的时候找不到就悄悄退回新手队服，
 * 看起来像从来没升过级 —— 所以按同一档位一件换一件。
 * 价格和门槛都对得上，换过去不用补差价，也没人白掉一级。
 */
const GEAR_RENAMES: Record<string, string> = {
  leather: 'elite',
  knight: 'pro',
  shadow: 'legend',
  dagger: 'racket-blue',
  sword: 'racket-pro',
  staff: 'racket-gold',
  greatsword: 'racket-legend',
}

/** 把一个角色身上和衣柜里的旧 id 换成新 id，其余原样保留 */
export const retireOldGear = (a: AvatarProfile): AvatarProfile => {
  const rename = (id: string) => GEAR_RENAMES[id] ?? id
  return {
    ...a,
    owned: [...new Set(a.owned.map(rename))],
    equipped: Object.fromEntries(
      Object.entries(a.equipped)
        .filter(([, id]) => !!id)
        .map(([slot, id]) => [slot, rename(id as string)]),
    ) as AvatarProfile['equipped'],
  }
}

/* ------------------------------------------------------------------ *
 * 等级
 * ------------------------------------------------------------------ */

export type LevelTier = {
  /** 英文段位名，和 Dota 一致 */
  name: string
  /** [中文叫法, English]。英文那格和 name 相同，见 tierName */
  label: [string, string]
  /** 达到这个段位所需的累计积分 */
  min: number
  color: string
}

/**
 * 段位怎么写出来。
 *
 * 中文界面是「Herald 先锋」—— 英文名是叫法，中文是解释，两个都要。
 * 英文界面里两格是同一个词，再拼一次就成了「Herald Herald」，所以只留一个。
 */
export const tierName = (tier: LevelTier) =>
  pick(`${tier.name} ${tier.label[0]}`, tier.name)

/** 每个段位内部分几颗星 */
export const STARS_PER_TIER = 5

/** 冠绝之上每多少分升一级（冠绝 1、冠绝 2……） */
export const IMMORTAL_STEP = 100

/**
 * 段位照搬 Dota 那一套八段，一段不少。
 *
 * 门槛看 MMR：赢一场 +10（爆冷 +20），输一场 −10 但扣到 0 就打住。
 * 顺风局大致换算成净胜场：卫士 +5、中军 +10、统帅 +15、传奇 +30、
 * 万古 +40、超凡 +50、冠绝 +70；爆冷赢得多的话会快不少。
 *
 * 到了冠绝还能继续往上，每 100 分加一级，显示成「Immortal 1」。
 *
 * 各段跨度不是递增的：先锋／卫士／中军各 50，统帅 150，传奇／万古各 100，
 * 超凡 200。也就是说统帅那一段比后面的传奇、万古都更难熬 —— 这是特意的，
 * 前三段快速过掉给新人正反馈，统帅是第一道真正的坎。
 *
 * 门槛是纯常量，MMR 又是每次从整份比赛记录现算的（不落库），
 * 所以改这张表会把所有人的段位一起重算，不会留下「老数据按老规则」的烂账。
 */
export const PET_LEVELS: LevelTier[] = [
  { name: 'Herald', label: ['先锋', 'Herald'], min: LEVEL_MINS[0], color: '#8fa07d' },
  { name: 'Guardian', label: ['卫士', 'Guardian'], min: LEVEL_MINS[1], color: '#9fb0bf' },
  { name: 'Crusader', label: ['中军', 'Crusader'], min: LEVEL_MINS[2], color: '#5fb8a8' },
  { name: 'Archon', label: ['统帅', 'Archon'], min: LEVEL_MINS[3], color: '#7fc47f' },
  { name: 'Legend', label: ['传奇', 'Legend'], min: LEVEL_MINS[4], color: '#e3b344' },
  { name: 'Ancient', label: ['万古', 'Ancient'], min: LEVEL_MINS[5], color: '#b98cd8' },
  { name: 'Divine', label: ['超凡', 'Divine'], min: LEVEL_MINS[6], color: '#7fb3ff' },
  { name: 'Immortal', label: ['冠绝', 'Immortal'], min: LEVEL_MINS[7], color: '#ff8a3d' },
]

export type LevelInfo = {
  /** 段位下标，和 ShopItem.minLevel 对应 */
  index: number
  tier: LevelTier
  /** 显示用的完整名字，例如 'Archon' 或 'Immortal 3' */
  display: string
  /**
   * 冠绝之上的编号：0 = 冠绝本身，1 = 冠绝 1，以此类推。
   * 没到冠绝为 null。
   */
  immortalRank: number | null
  /** 下一段，已进冠绝为 null（冠绝之上按编号无限涨） */
  next: LevelTier | null
  /** 距离下一段（或下一个冠绝编号）还差多少分 */
  toNext: number
  /** 当前段位内的进度 0~1 */
  progress: number
  /**
   * 段位内的第几颗星（1~5）。
   * 冠绝不分星，改用编号，返回 null。
   */
  star: number | null
}

/**
 * 由 MMR 算出段位。
 * MMR 本身已经夹在 0 以上，这里再夹一次纯粹是防御。
 */
export function levelOf(mmr: number): LevelInfo {
  const pts = Math.max(0, mmr)
  const index = levelIndexOf(pts)
  const tier = PET_LEVELS[index]
  const next = PET_LEVELS[index + 1] ?? null

  // 冠绝：不再有下一段，改成每 IMMORTAL_STEP 分一个编号，可以一直往上
  if (!next) {
    const over = pts - tier.min
    const immortalRank = Math.floor(over / IMMORTAL_STEP)
    const intoStep = over - immortalRank * IMMORTAL_STEP
    return {
      index,
      tier,
      display: immortalRank > 0 ? `${tier.name} ${immortalRank}` : tier.name,
      immortalRank,
      next: null,
      toNext: IMMORTAL_STEP - intoStep,
      progress: intoStep / IMMORTAL_STEP,
      star: null,
    }
  }

  const span = next.min - tier.min
  const progress = span > 0 ? (pts - tier.min) / span : 1
  return {
    index,
    tier,
    display: tier.name,
    immortalRank: null,
    next,
    toNext: next.min - pts,
    progress,
    // 刚进这一段就是 1 星，差一分升段还是 5 星
    star: Math.min(STARS_PER_TIER, Math.floor(progress * STARS_PER_TIER) + 1),
  }
}

/** 某段位第 n 颗星对应多少 MMR，用来告诉人「再赢几场亮下一颗星」 */
export function starThreshold(tierIndex: number, star: number): number {
  const tier = PET_LEVELS[tierIndex]
  const next = PET_LEVELS[tierIndex + 1]
  if (!tier || !next) return tier?.min ?? 0
  const span = next.min - tier.min
  return tier.min + Math.ceil((span * (star - 1)) / STARS_PER_TIER)
}

/* ------------------------------------------------------------------ *
 * 积分、防刷分、加注 —— 规则本体都搬到了 supabase/functions/_shared/coins.ts
 * （服务端要跑同一份），这里转出去，别处照旧从 avatar 引。
 * ------------------------------------------------------------------ */

export {
  UPSET_MULTIPLIER,
  BLOWOUT_MULTIPLIER,
  isBlowout,
  MIN_SCORING_MS,
  scoringSpan,
  tooQuick,
  REPEAT_FULL,
  REPEAT_HALF,
  repeatFactor,
  STAKE_MULTIPLIER,
  STAKE_COIN_LOSS,
  STAKED_BLOWOUT_BONUS,
  STAKED_BLOWOUT_COIN_BONUS,
  STAKED_BLOWOUT_MULTIPLIER,
  stakeParticipants,
  stakePending,
  stakeSettled,
  stakeApplies,
  balanceOf,
} from '../../supabase/functions/_shared/coins'
export type { MatchImpact, MatchOutcome } from '../../supabase/functions/_shared/coins'

/**
 * 一个人的进度。算账的那几项（胜负、MMR、金币）来自 _shared/coins.ts，
 * 那边的段位只有下标；这里再补上名字、颜色、星星 —— 那些是显示的事，
 * 服务端用不着。
 */
export type Progress = Omit<SharedProgress, 'level'> & {
  level: LevelInfo
}

export const emptyProgress = (): Progress => ({
  wins: 0,
  losses: 0,
  mmr: 0,
  coins: 0,
  level: levelOf(0),
})

/**
 * 按时间顺序重放所有比赛 —— 算法本体（为什么必须一场一场推、
 * 加成怎么叠、防刷分怎么折）在 supabase/functions/_shared/coins.ts，
 * 服务端跑的是同一份。这里只是把段位下标补成完整的 LevelInfo。
 */
export function replayMatches(matches: Match[]): {
  progress: Map<string, Progress>
  outcomes: Map<string, MatchOutcome>
} {
  const { progress, outcomes } = replayShared(matches)
  const full = new Map<string, Progress>()
  for (const [id, p] of progress) full.set(id, { ...p, level: levelOf(p.mmr) })
  return { progress: full, outcomes }
}

export function progressByPlayer(matches: Match[]): Map<string, Progress> {
  return replayMatches(matches).progress
}

/**
 * 某一场比赛的账。
 *
 * 友谊赛和还没打完的场次没有账（它们本来就不进 MMR），返回 null，
 * 由调用方决定怎么说 —— 赛后页面会明写「这场不算 MMR」。
 */
export const outcomeOf = (
  matches: Match[],
  matchId: string,
): MatchOutcome | null => replayMatches(matches).outcomes.get(matchId) ?? null

/** MMR 走势上的一个点 */
export type MmrPoint = {
  /** 这一场打完的时间；起点那一项跟第一场同时 */
  at: number
  /** 起点那一项没有对应的比赛，是空串 */
  matchId: string
  mmr: number
  /** 这一场的增减，起点是 0 */
  delta: number
}

/**
 * 某个人的 MMR 走势，按时间顺序，第一项是他打第一场之前的起点。
 *
 * 横轴故意用「第几场」而不是日期：羽球是一晚上打六场、然后隔一周再打，
 * 按日期铺开的话所有起伏都挤成几根竖线，中间全是空白。
 * 而且大家自己也是按场数记的（「我最近十场」），不是按天。
 */
export function mmrTimeline(matches: Match[], playerId: string): MmrPoint[] {
  const { outcomes } = replayMatches(matches)
  const endedAt = new Map(matches.map((m) => [m.id, m.endedAt ?? m.startedAt ?? 0]))
  const out: MmrPoint[] = []
  // outcomes 是重放时按时间顺序塞进去的，Map 保持插入顺序
  for (const [id, o] of outcomes) {
    const mine = o.impacts.find((i) => i.playerId === playerId)
    if (!mine) continue
    const at = endedAt.get(id) ?? 0
    if (out.length === 0) {
      out.push({ at, matchId: '', mmr: mine.mmrBefore, delta: 0 })
    }
    out.push({ at, matchId: id, mmr: mine.mmrAfter, delta: mine.delta })
  }
  return out
}

export const progressOf = (playerId: string, matches: Match[]): Progress =>
  progressByPlayer(matches).get(playerId) ?? emptyProgress()

/** 只关心赢了几场的地方用这个 */
export const winCount = (playerId: string, matches: Match[]): number =>
  progressOf(playerId, matches).wins

/* ------------------------------------------------------------------ *
 * 角色档案
 * ------------------------------------------------------------------ */

export type AvatarProfile = {
  playerId: string
  sex: AvatarSex
  /** 肤色档位下标，免费换 */
  skin: number
  /** 已买下的装备 id */
  owned: string[]
  /** 当前每个槽位穿着什么 */
  equipped: Partial<Record<AvatarSlot, string>>
  /** 累计花掉的金币。只有这个和 owned 需要落库 */
  spent: number
  createdAt: number
}

/** 换性别时把发型换成对应性别的免费款，否则会顶着异性发型 */
export const defaultHair = (sex: AvatarSex): string =>
  sex === 'm' ? 'm-short' : 'f-bob'

/**
 * 补上分层换装的开局装备：白送的那几件塞进衣柜，空着的槽位穿上第一件。
 *
 * 幂等，重复跑没事 —— 所以三个地方都能用同一份：新建角色、换性别、
 * 以及老存档的迁移（素材是后来才加的，之前建的女号身上一件都没有，
 * 不补的话打开角色页只有一个底图，看起来像没穿衣服）。
 *
 * 已经穿着的不动。手上有更贵的球拍，不该被开局那把顶掉。
 */
export const grantDressUp = (a: AvatarProfile): AvatarProfile => {
  if (!dressUpFor(a.sex)) return a
  const starters = dressStartersFor(a.sex)
  const owned = [...new Set([...a.owned, ...starters])]
  const mine = new Set(dressItemsFor(a.sex).map((i) => i.id))

  const equipped = { ...a.equipped }
  for (const slot of DRESS_SLOTS) {
    const now = equipped[slot]
    if (now && mine.has(now)) continue
    /*
     * 空着，或者穿着的是另一个性别那套（换性别之后会这样 ——
     * 两套的 id 不通用）。挑这个槽位里已经买过的最贵的一件穿上，
     * 没买过就穿白送的那件。
     *
     * 挑最贵的是为了换回来时能自动穿回好东西：owned 从来不清空，
     * 换过去换回来，攒下的家当还在身上。
     */
    const best = dressItemsFor(a.sex)
      .filter((i) => i.slot === slot && owned.includes(i.id))
      .sort((x, y) => y.price - x.price)[0]
    equipped[slot] = best?.id ?? dressId(a.sex, slot, 0)
  }
  return { ...a, owned, equipped }
}

/**
 * 老三样也一起给：换性别、或者以后把分层素材撤掉时，
 * SVG 那条路还得有东西穿，不然人是光的。
 */
export const newAvatar = (playerId: string, sex: AvatarSex): AvatarProfile =>
  grantDressUp({
    playerId,
    sex,
    skin: 0,
    // 免费那几件直接送，新号一进来就穿戴整齐
    owned: [...STARTER_IDS],
    equipped: { hair: defaultHair(sex), outfit: 'tee', weapon: 'racket' },
    spent: 0,
    createdAt: Date.now(),
  })

export type BuyBlock = 'owned' | 'level' | 'money' | null

/**
 * 能不能买。返回挡住的原因，界面直接拿来显示，
 * 免得每处自己拼「段位不够」还是「金币不够」。
 *
 * 两道关分别看两个数：段位门槛看 MMR（会掉），价格看金币（不会掉）。
 * 所以输球可能让你暂时买不了某件高段位的货，但不会没收已经买下的东西。
 */
export function buyBlocker(
  item: ShopItem,
  avatar: AvatarProfile | undefined,
  progress: Progress,
): BuyBlock {
  if (avatar?.owned.includes(item.id)) return 'owned'
  if (progress.level.index < item.minLevel) return 'level'
  if (balanceOf(avatar, progress.coins) < item.price) return 'money'
  return null
}

/** 身上装备的总价值，用来显示「这身行头值多少」 */
export function outfitValue(avatar: AvatarProfile | undefined): number {
  if (!avatar) return 0
  return SLOT_ORDER.reduce((sum, slot) => {
    const id = avatar.equipped[slot]
    return sum + (id ? (itemById(id)?.price ?? 0) : 0)
  }, 0)
}
