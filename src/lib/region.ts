/* ------------------------------------------------------------------ *
 * 州
 *
 * 马来西亚十三州加三个联邦直辖区。存在这儿只为一件事：
 * 让「我在雪兰莪排第几」这个数算得出来 —— 那比「全国第 147」
 * 有劲得多，而有劲正是让人想再打一场的东西。
 *
 * -------------------------------------------------------------------
 * 为什么要归一化，不直接存人填的那串字
 *
 * 同一个州这边的人会写成「雪兰莪」「Selangor」「雪州」「SELANGOR」，
 * 地址里还常常写成「Petaling Jaya, Selangor」。原样存进去的话，
 * 一个州会在榜上裂成四五个，而每一个都只有几个人。
 *
 * 所以：认得出来的归到同一个标准名，认不出来的就是空 ——
 * 空的人只上全国榜，不上地区榜。**不猜**：猜错了把人放进
 * 隔壁州的榜里，比不放他进去更糟。
 * ------------------------------------------------------------------ */

/** 标准州名。中文是显示用的，英文是匹配和存储用的 */
export const STATES: { id: string; zh: string; en: string }[] = [
  { id: 'johor', zh: '柔佛', en: 'Johor' },
  { id: 'kedah', zh: '吉打', en: 'Kedah' },
  { id: 'kelantan', zh: '吉兰丹', en: 'Kelantan' },
  { id: 'melaka', zh: '马六甲', en: 'Melaka' },
  { id: 'negeri-sembilan', zh: '森美兰', en: 'Negeri Sembilan' },
  { id: 'pahang', zh: '彭亨', en: 'Pahang' },
  { id: 'penang', zh: '槟城', en: 'Penang' },
  { id: 'perak', zh: '霹雳', en: 'Perak' },
  { id: 'perlis', zh: '玻璃市', en: 'Perlis' },
  { id: 'sabah', zh: '沙巴', en: 'Sabah' },
  { id: 'sarawak', zh: '砂拉越', en: 'Sarawak' },
  { id: 'selangor', zh: '雪兰莪', en: 'Selangor' },
  { id: 'terengganu', zh: '登嘉楼', en: 'Terengganu' },
  { id: 'kl', zh: '吉隆坡', en: 'Kuala Lumpur' },
  { id: 'putrajaya', zh: '布城', en: 'Putrajaya' },
  { id: 'labuan', zh: '纳闽', en: 'Labuan' },
]

/**
 * 除了标准名之外还认得的写法。
 *
 * 这份表是会长的 —— 每次发现有人这么写又没被认出来，就往里加一行。
 * 加错了的代价很小（多认一种写法），漏了的代价是那个人不上地区榜。
 */
const ALIASES: Record<string, string> = {
  /* 简称 */
  雪州: 'selangor',
  雪隆: 'selangor',
  吉隆玻: 'kl',
  隆市: 'kl',
  槟州: 'penang',
  甲州: 'melaka',
  丹州: 'kelantan',
  柔州: 'johor',
  /* 英文里的别名和旧拼法 */
  'kuala lumpur': 'kl',
  'wilayah persekutuan': 'kl',
  'wp kuala lumpur': 'kl',
  kl: 'kl',
  'pulau pinang': 'penang',
  'penang island': 'penang',
  georgetown: 'penang',
  malacca: 'melaka',
  'n. sembilan': 'negeri-sembilan',
  'n sembilan': 'negeri-sembilan',
  ns: 'negeri-sembilan',
  trengganu: 'terengganu',
  /* 常见的市，落在哪个州是确定的 —— 地址里往往只写到市 */
  'petaling jaya': 'selangor',
  'shah alam': 'selangor',
  'subang jaya': 'selangor',
  klang: 'selangor',
  puchong: 'selangor',
  kajang: 'selangor',
  'johor bahru': 'johor',
  ipoh: 'perak',
  seremban: 'negeri-sembilan',
  'kota kinabalu': 'sabah',
  kuching: 'sarawak',
  八打灵: 'selangor',
  蕉赖: 'selangor',
  加影: 'selangor',
  新山: 'johor',
  怡保: 'perak',
  芙蓉: 'negeri-sembilan',
  亚庇: 'sabah',
  古晋: 'sarawak',
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/* ------------------------------------------------------------------ *
 * 邮编 → 州
 *
 * 马来西亚的邮编前两位对应的州是固定的，这是地址里**最靠得住**的一个
 * 信号：路名会撞州名（Jalan Perak 在吉隆坡，Jalan Kedah 在槟城），
 * 邮编不会。所以先看邮编，认不出邮编再看文字。
 *
 * 前两位 → 州（参照 Pos Malaysia 的分区）：
 *   01–02 玻璃市  05–09 吉打  10–14 槟城  15–18 吉兰丹  20–24 登嘉楼
 *   25–28、39、49、69 彭亨  30–36 霹雳  40–48、63、64、68 雪兰莪
 *   50–60 吉隆坡  62 布城  70–73 森美兰  75–78 马六甲  79–86 柔佛
 *   87 纳闽  88–91 沙巴  93–98 砂拉越
 * 不在表里的前缀（没人用的号段）就是 null —— 不猜。
 * ------------------------------------------------------------------ */
export function stateOfPostcode(code: string): string | null {
  if (!/^\d{5}$/.test(code)) return null
  const n = Number(code.slice(0, 2))
  const inRange = (a: number, b: number) => n >= a && n <= b
  if (inRange(1, 2)) return 'perlis'
  if (inRange(5, 9)) return 'kedah'
  if (inRange(10, 14)) return 'penang'
  if (inRange(15, 18)) return 'kelantan'
  if (inRange(20, 24)) return 'terengganu'
  if (inRange(25, 28) || n === 39 || n === 49 || n === 69) return 'pahang'
  if (inRange(30, 36)) return 'perak'
  if (inRange(40, 48) || n === 63 || n === 64 || n === 68) return 'selangor'
  if (inRange(50, 60)) return 'kl'
  if (n === 62) return 'putrajaya'
  if (inRange(70, 73)) return 'negeri-sembilan'
  if (inRange(75, 78)) return 'melaka'
  if (inRange(79, 86)) return 'johor'
  if (n === 87) return 'labuan'
  if (inRange(88, 91)) return 'sabah'
  if (inRange(93, 98)) return 'sarawak'
  return null
}

/** 英文要卡词边界：「kl」不能命中「Klang」，「ns」不能命中「Jalan Insan」 */
function lastIndexOfWord(haystack: string, word: string): number {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(^|[^a-z])${esc}(?=[^a-z]|$)`, 'g')
  let last = -1
  for (let m = re.exec(haystack); m; m = re.exec(haystack)) {
    last = m.index + m[1].length
    re.lastIndex = last + 1
  }
  return last
}

/**
 * 从一段地址里认出州。认不出来返回 null。
 *
 * 两步：
 *   1. 邮编（最靠得住，见 stateOfPostcode）。有好几个五位数时取最后一个 ——
 *      邮编总在地址后半段，前面的五位数多半是门牌、地段号。
 *   2. 文字：标准州名、别名、常见的市，全部找一遍，取**最靠后**出现的那个。
 *      马来西亚的地址州名写在最后；路名里的州名（Jalan Perak、Jalan Kedah）
 *      在前面。原来是按州的列表顺序取第一个命中的，于是「Jalan Perak,
 *      Kuala Lumpur」被判成霹雳。
 */
export function stateOf(text: string | null | undefined): string | null {
  if (!text) return null

  /* 不用后行断言 (?<!…)：Safari 16.4 以前不认，整个 App 会在加载时直接白屏 */
  const codes = [...text.matchAll(/(^|\D)(\d{5})(?!\d)/g)].map((m) => m[2])
  for (let i = codes.length - 1; i >= 0; i--) {
    const id = stateOfPostcode(codes[i])
    if (id) return id
  }

  const s = norm(text)
  let best: { id: string; at: number } | null = null
  const consider = (id: string, at: number) => {
    if (at >= 0 && (!best || at > best.at)) best = { id, at }
  }
  const find = (word: string, id: string) => {
    const w = norm(word)
    if (/^[a-z. ]+$/.test(w)) consider(id, lastIndexOfWord(s, w))
    else consider(id, s.lastIndexOf(w))
  }
  for (const st of STATES) {
    find(st.en, st.id)
    find(st.zh, st.id)
  }
  for (const [alias, id] of Object.entries(ALIASES)) find(alias, id)
  return (best as { id: string; at: number } | null)?.id ?? null
}

/** 州的显示名。认不出来的 id 原样返回，不至于显示成空白 */
export function stateName(id: string | null | undefined, zh: boolean): string {
  if (!id) return ''
  const st = STATES.find((x) => x.id === id)
  if (!st) return id
  return zh ? st.zh : st.en
}
