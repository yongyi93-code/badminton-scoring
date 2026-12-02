/** 队伍：A 队 / B 队 */
export type TeamSide = 'A' | 'B'

/** 水平分级，1 = 新手，5 = 高手。喂给轮转配对算法做实力平衡 */
export type Level = 1 | 2 | 3 | 4 | 5

/** 性别，'-' 表示未填。混双模式需要 */
export type Gender = 'M' | 'F' | '-'

export type MatchType = 'singles' | 'doubles' | 'mixed'

export type Player = {
  id: string
  name: string
  level: Level
  gender: Gender
  /** 退群的人隐藏在选人列表外，但历史战绩保留 */
  archived: boolean
  createdAt: number
  /**
   * 认领这个球员的登录账号 id。
   *
   * 有主 = 这是某个人自己，他在自己手机上建的或者认领的；
   * 无主 = 别人代建的（不装 App 的球友、临时来的客人），谁都能帮他记分。
   *
   * 可选：本地建的球员在没登录时就是无主的，之后认领才补上。
   */
  ownerId?: string | null
  /**
   * 这个名字已经并进了谁（球员 id）。
   *
   * 别人帮忙加的名字，本人注册后认领、而他已经有自己的名字时，
   * 两边战绩并成一个，这一个就收起来（archived）并记下去向。
   * 记下来是为了让它不会再出现在「可以认领」的名单上，
   * 也让以后查数据的人知道它去哪了。见 lib/claimPlayer.ts。
   */
  mergedInto?: string
}

export type Rules = {
  /** 每局目标分，默认 21 */
  pointsToWin: number
  /** 是否需净胜 2 分（20 平后打到净胜 2 分） */
  winBy2: boolean
  /** 封顶分，到此分先得者直接胜，默认 30 */
  cap: number
  /** 1 = 一局定胜负，3 = 三局两胜 */
  bestOf: 1 | 3
}

export const DEFAULT_RULES: Rules = {
  pointsToWin: 21,
  winBy2: true,
  cap: 30,
  bestOf: 1,
}

/** 可选的每局分数 */
export const POINTS_OPTIONS = [11, 15, 21] as const

/**
 * 各分制对应的封顶分：21 分制封顶 30（现行 BWF 规则），
 * 15 分制封顶 21，11 分制封顶 15。表里没有的分制按「目标分 + 9」兜底。
 * 封顶分必须跟着目标分走，否则 11 分制的一个平分能拖到 30 分才结束。
 */
export const capFor = (pointsToWin: number): number =>
  ({ 11: 15, 15: 21, 21: 30 })[pointsToWin] ?? pointsToWin + 9

export type Fee = {
  /** 场地费总额 */
  courtFee: number
  /** 用了几筒/几个球 */
  shuttleCount: number
  /** 每筒/每个球单价 */
  shuttleUnitPrice: number
  /** 已付款的球员 id */
  paidPlayerIds: string[]
}

/**
 * 打法模式。
 * free     自由模式 —— 公平轮转配对，什么时候结束自己决定
 * king     车轮赛（打上打落）—— 赢的留场，输的排队尾
 * rotation 轮转赛（X 人转）—— 开局生成固定赛程，打完为止
 */
export type SessionFormat = 'free' | 'king' | 'rotation' | 'friendly'

/*
 * 文案表一律存成 [中文, English] 两元组，用的地方 t(...FORMAT_LABELS[f]) 展开。
 * 这样漏翻一句 TypeScript 当场就报元组长度不对，不会等到线上才发现。
 */
export const FORMAT_LABELS: Record<SessionFormat, [string, string]> = {
  free: ['自由模式', 'Free play'],
  king: ['车轮赛', 'King of the court'],
  rotation: ['轮转赛', 'Round robin'],
  friendly: ['友谊赛', 'Club friendly'],
}

/**
 * 友谊赛：两个俱乐部对打。
 *
 * 每一场都是主队 vs 客队（teamA 一定是主队），自动配对只在各自阵营里选人。
 *
 * 客队球员只属于这一场球局，不进正式球员名单 —— 别人俱乐部的人混进
 * 名单和排行榜，只会让自己这边的榜变得没法看。所以他们的名字直接存在
 * 这里，id 带 GUEST_PREFIX 前缀，一眼能认出来不是自己人。
 *
 * 友谊赛的比赛全部标 friendly，不进 MMR、段位和累计排行榜 ——
 * 客队大多只打这一晚，让他们的战绩去搅动常年累计的榜没有意义。
 */
export type FriendlySetup = {
  /** 主队（自己这边）名字 */
  homeName: string
  awayName: string
  /** 客队球员，只在这场球局里存在 */
  awayPlayers: GuestPlayer[]
}

export type GuestPlayer = {
  id: string
  name: string
  gender: Gender
}

/** 客队球员 id 的前缀，用来和正式球员区分 */
export const GUEST_PREFIX = 'guest:'

export const isGuestId = (id: string) => id.startsWith(GUEST_PREFIX)

/**
 * 配对时怎么用 MMR。
 *
 * balanced 均衡（高带低）—— 一场里高分带低分，两队平均分尽量相等。
 *          图的是每一场都咬得紧，混合水平的球局用这个。
 * tiered   同级（强打强）—— 尽量挑水平接近的四个人凑一场，
 *          高分打高分、低分打低分。图的是各打各的强度。
 *
 * 两种都还是先满足「已打场数最少的人必须上场」这条硬约束，
 * 谁也不会因为分数被晾在场下。
 */
export type PairingMode = 'balanced' | 'tiered'

export const PAIRING_MODE_LABELS: Record<PairingMode, [string, string]> = {
  balanced: ['均衡（高带低）', 'Balanced'],
  tiered: ['同级（强打强）', 'By level'],
}

export const PAIRING_MODE_HINTS: Record<PairingMode, [string, string]> = {
  balanced: [
    '一场里高分带低分，两队实力尽量拉平，每一场都咬得紧',
    'Strong players carry weaker ones so both sides are even and every game stays close',
  ],
  tiered: [
    '挑水平接近的人凑一场，高分打高分、低分打低分',
    'Players of similar level play each other — strong with strong, beginners with beginners',
  ],
}

/** 旧球局没存这个字段，统一从这里取 */
export const pairingModeOf = (session: Session): PairingMode =>
  session.pairingMode ?? 'balanced'

/**
 * 结束条件。三项都可留空 = 不限。
 * totalMatches / durationMinutes 是「上限」，谁先到就提示该结束了；
 * perPlayerMatches 是「下限」，用来提示「还有几个人没打够」。
 */
export type EndCondition = {
  /** 总场数上限 */
  totalMatches?: number
  /** 时长上限（分钟） */
  durationMinutes?: number
  /** 每人至少打满几场 */
  perPlayerMatches?: number
}

/** 车轮赛默认连胜上限，防止高手组合霸场一整晚 */
export const DEFAULT_STREAK_CAP = 3

/** 轮转赛默认每人打几场 */
export const DEFAULT_ROTATION_PER_PLAYER = 6

export type Session = {
  id: string
  /** ISO 日期字符串 yyyy-mm-dd */
  date: string
  /**
   * 几点的局，24 小时制 "HH:mm"。
   *
   * 球局公开之后，别人要靠这一栏决定去不去 —— 光有「9 月 10 号 · 城中」
   * 是决定不了的，八点的局和十点的局是两回事。
   *
   * 可选：这之前的球局没有这个字段，那时候开局就等于「现在开打」，
   * 时间没有意义。老球局照样打得开，只是卡片上不显示时间。
   */
  time?: string
  venue: string
  /** 场地数 */
  courtCount: number
  /** 今晚出席的球员 id */
  playerIds: string[]
  /** 暂时不参与排场的人（受伤、去买水）；旧数据里可能没有这个字段 */
  restingIds?: string[]
  /** 自动排场时默认用哪种赛制 */
  defaultType: MatchType
  rules: Rules
  fee: Fee
  status: 'active' | 'ended'
  createdAt: number
  endedAt?: number

  /* --- 以下都是 v1.1 新增，旧数据没有这些字段，全部按可选处理 --- */

  /** 打法模式；缺失视为 'free'，保证 v1 存下来的球局还能打开 */
  format?: SessionFormat
  endCondition?: EndCondition
  /** 车轮赛连胜上限，0 = 不限 */
  kingStreakCap?: number
  /** 轮转赛生成赛程时设的每人场数，仅用于展示 */
  rotationPerPlayer?: number
  /** 自动配对怎么用 MMR；缺失视为 'balanced' */
  pairingMode?: PairingMode
  /** 友谊赛的两队信息，format === 'friendly' 时才有 */
  friendly?: FriendlySetup

  /**
   * 私人局：不挂到全 App 的公开列表上。
   *
   * 默认不勾（= 公开）。这个 App 接下来要做的事就是让人找得到局，
   * 所以「能被找到」是常态，「藏起来」才是那个要特意去点的选择 ——
   * 和「谁看得到我的动态」那边的默认值正好相反，理由也正好相反：
   * 一条动态默认给全世界看是会后悔的，一场球局默认没人找得到是
   * 没意义的。
   *
   * 公开出去的只有：球馆、州、日期时间、几片场、几个人、上限、
   * 谁开的。比分、球员名单、聊天一样都不出群（见 lib/openBoard.ts）。
   *
   * 旧数据里没有这个字段 —— 但那些局**不会因此被公开**：
   * 公开列表只收「还活着而且还新鲜」的局（见 shouldPublish）。
   */
  private?: boolean

  /**
   * 最多几个人。0 或者没有这个字段 = 不限。
   *
   * 场地是订好的、钱是 AA 的 —— 来的人比场地能容下的多，
   * 后面那几个整晚在旁边坐着。所以这是硬上限：满了就加不进来，
   * 不是提醒一下还能硬挤。
   *
   * 上限由开局的人自己定，也随时改得动（有人临时不来了就调小，
   * 多订了一片场就调大）。
   */
  maxPlayers?: number

  /**
   * 谁开的这个局（球员 id）。
   *
   * 球局现在是公开的：任何人开局，所有人都能在首页看见「谁在哪开了局」，
   * 自己点进去加入。列表上得写清楚是谁开的，不然一堆同一个球馆的局
   * 根本分不出该进哪个。
   *
   * 可选：这之前建的球局没有这个字段，照样能打开。
   */
  createdBy?: string

  /**
   * 要不要开局的人点头，别人才进得来。缺失 = 不用，点了就进。
   *
   * 熟人局不需要这个：谁来都行，多一道手续只是添麻烦。
   * 但球局是全马来西亚都看得见的，有几种局开局的人得挑人 ——
   * 固定班底的周三局、水平差太多会打得难受的强手局、
   * 已经跟场馆报了人数的局。挑不了人，他就干脆不在这儿开了。
   *
   * 所以这是开局时自己选的一个开关，不是全局规矩。
   */
  approval?: boolean

  /**
   * 申请了还没被处理的人。
   *
   * 和 playerIds 分开两栏，不是在 playerIds 里加个标记：
   * 排场、休息轮次、AA 分账全都读 playerIds，任何一个地方漏判
   * 「这个人还没通过」，都会把一个没进来的人排上场。
   * 分成两栏的话，漏判的代价是「他不出现」，而不是「他被排进去了」。
   */
  pendingIds?: string[]
}

/** 旧数据没有 format 字段，统一从这里取，避免各处散落 ?? 'free' */
export const formatOf = (session: Session): SessionFormat =>
  session.format ?? 'free'

/**
 * 一局的发球初始状态。
 * 羽球双打规则：球员只在「自己发球时得分」才换左右区，
 * 因此必须记住开局站位才能正确推导当前发球者与站位。
 */
export type ServeInit = {
  /** 本局首先发球的队伍 */
  servingTeam: TeamSide
  /** A 队开局站右发球区的球员（单打时即该队球员） */
  rightA: string
  /** B 队开局站右发球区的球员 */
  rightB: string
}

export type Game = {
  a: number
  b: number
  /**
   * 逐分记录（每一分由哪队拿下），用于撤销与发球方推导。
   * 为 null 表示这局是「直接输入最终比分」录进来的，没有逐分数据。
   */
  points: TeamSide[] | null
  /** 直接输入比分时为 null */
  serveInit: ServeInit | null
}

export type MatchStatus = 'queued' | 'playing' | 'done'

export type Match = {
  id: string
  sessionId: string
  /** 分配到第几片场（0 起）；排队中为 null */
  courtIndex: number | null
  type: MatchType
  /** 单打 1 人，双打 2 人 */
  teamA: string[]
  teamB: string[]
  games: Game[]
  status: MatchStatus
  /** 创建顺序号，用于「休息了几轮」的推导 */
  seq: number
  startedAt?: number
  endedAt?: number
  /**
   * 第一分记下来的那一刻。
   *
   * 和 startedAt 分开：startedAt 是「摆上场」，那之后还要热身、等对手、
   * 买水，可能过十分钟才真开打。要判「这一场打了多久」，得从真的开始
   * 算分那一刻起。
   *
   * 「直接输入最终比分」的场次没有这个 —— 那种录法本来就没有第一分。
   */
  firstPointAt?: number
  /**
   * 最后一次记分动作的时刻：点了一分，或者保存了一次「直接输入最终比分」。
   *
   * 用它而不用 endedAt 当终点，是因为 endedAt 是「点打完」的时间。
   * 那两者之间可以隔很久 —— 十秒点完 21 分，然后把手机丢那儿等三分钟
   * 再点打完，用 endedAt 就正好放过这种。
   *
   * 这一列还兼着「这条记录是不是新版本记的」：新版本两条路（逐分、
   * 直接输入）都会写它，老数据一律没有。时长规矩靠它来只管新数据，
   * 不去翻旧账。
   */
  lastPointAt?: number
  /**
   * 加注：开打前双方讲好，这一场算双倍。
   *
   * 只能在记第一分之前定 —— 一旦开始记分就锁住了。不锁的话，
   * 打到 20:5 再来加注就是白捡，那不叫赌注。
   *
   * 「直接输入最终比分」录的场次加注不算数（见 stakeApplies）：
   * 那种录法是打完之后才录的，加注的人已经知道谁赢了。
   */
  staked?: boolean
  /** 谁发起的加注。发起就等于他同意了，不用再点一次确认 */
  stakeBy?: string
  /**
   * 已经点过确认的球员。
   *
   * 场上其余每一个人都要在自己手机上点一次，这一场才开得了 ——
   * 加注是四个人的钱和分，不能由拿着手机的那个人替所有人决定。
   */
  stakeOk?: string[]
  /**
   * 友谊赛的比赛。标在比赛上而不是靠球局查 —— 统计全是从比赛记录直接推导的，
   * 挂在比赛上才能在 decidedMatches 一处就过滤干净，不会漏掉某条统计路径。
   */
  friendly?: boolean
  /**
   * 谁按的「打完」（球员 id）。
   *
   * 记这个不是为了追责，是为了知道**该问谁**：确认要由记分人之外的人来点，
   * 而队友的确认证明不了比分（他和记分的人赢输一起走）。
   *
   * 老数据没有这一列。没有就当「不知道谁记的」，那时两队谁确认都算数。
   */
  recordedBy?: string
  /**
   * 点过「比分没错」的球员 id。
   *
   * 不是及格线 —— 没人点的场次照样算分。它是个正面标记：
   * 陌生人之间，一场有对手确认过的比赛才值得被当真。见 lib/confirm.ts。
   */
  scoreOk?: string[]
  /**
   * 说「这个比分不对」的人，以及**他认为应该是多少**。
   *
   * 「应该是多少」这一半是关键。光说「不对」的话，拿手机的人只能
   * 挨个去问，而多半的争议本来就是手滑多点了一分 —— 对方说出那个数，
   * 一眼就能认出来，一个按钮就改完了。
   *
   * **不会**把这一场从 MMR 里拿掉。拿掉的话每个输的人都会点它 ——
   * 那是给输的人一个稳赚的按钮。它只是个标记，加一份改法。
   */
  disputes?: Dispute[]
  /**
   * 老版本只记了「谁说不对」，没记他认为是多少。
   *
   * 只读不写：这个字段活了不到一个下午（第一版异议制上线到这一版之间），
   * 但线上真可能有几条。显示的时候还认它，新的一律写 disputes。
   */
  disputedBy?: string[]
  /**
   * 这一场被作废了 —— 谁的战绩里都不算（仲裁，见 lib/confirm.ts）。
   *
   * 只有**被提过异议**的场次作废得了，而且只有管理员能做。这是
   * 「两边都不肯让」那条死路的唯一出口：管理员不在场、没得看，
   * 判谁对只是猜，所以他判的不是对错，是**这一场不作数**。
   *
   * 记的是时刻不是布尔：一个 `voided: false` 和「没这个字段」在
   * JSON 里是两回事，而这张表是整个对象覆盖同步的 —— 用时刻的话，
   * 「有没有」和「什么时候」一个字段回答完，也不会出现
   * 「作废过又恢复了」这种半截状态。
   */
  voidedAt?: number
  /** 谁作废的。记账号 id（uid），和动态下架那边同一个口径 */
  voidedBy?: string
}

/** 一次异议：谁提的，他认为比分是多少 */
export type Dispute = {
  by: string
  /**
   * 他报的比分，一局一行。
   *
   * 只存两个数 —— 逐分记录（Game.points）是记分的人那一路点出来的，
   * 提异议的人手里没有，也不该编一份出来。所以采纳之后那一局的
   * points 置空，和「直接输入最终比分」录进来的那种一样。
   */
  games: { a: number; b: number }[]
}

/** 由比赛记录推导出的球员统计，不落库 */
/**
 * 赛前竞猜：场边的人押金币猜一场比赛谁赢。只押金币，不涉及真钱。
 *
 * 每一注单独一行同步（kind = 'prediction'），不塞进比赛那一行 ——
 * 比赛那一行记分的人每一分都在写，押注的手机再写同一行，
 * 后写的会把对方的改动整行盖掉。分开存就互不相干。
 * 规则和结算见 lib/predictions.ts。
 */
export type Prediction = {
  /** `${matchId}:${playerId}` —— 一个人一场只押一注，改押就是覆盖 */
  id: string
  matchId: string
  /** 押注的人（球员 id） */
  by: string
  pick: TeamSide
  stake: number
  /** 押的时间。晚于这一场第一分的不算（防看着比分押） */
  at: number
}

export type PlayerStats = {
  playerId: string
  games: number
  wins: number
  losses: number
  winRate: number
  pointsFor: number
  pointsAgainst: number
  diff: number
  /** 当前连胜（负数表示连败） */
  streak: number
  /** 是否达到上榜门槛（默认 3 场） */
  qualified: boolean
}

/** 上榜所需最少场次 */
export const RANK_MIN_GAMES = 3

/**
 * 一条人工发的公告。
 *
 * 首页那条快讯全部是从比赛记录现算的 —— 谁升段、谁连胜、哪个馆谁是
 * 第一。算得出来的东西不用人操心，但「这周五改去力天」「下周暂停一次」
 * 这类事情算不出来，只能有人说。
 *
 * 和快讯的区别也在这儿：快讯没有作者、删不掉（数据变了它自己就变），
 * 公告有作者、能删。
 */
export type Announcement = {
  id: string
  text: string
  /** 谁发的（球员 id） */
  authorId: string
  createdAt: number
  /**
   * 发在哪一场球局里。这一栏决定了谁看得见。
   *
   * 有   = 局内消息，球员在球局看板里发的，只有那一局的人看得见。
   *        「我迟到十分钟」只跟今晚这一局的人有关，摆到首页就是噪音。
   * 没有 = 全群公告，所有人在首页顶上那排轮播里看得见。
   *
   * 全群公告今天还没有发的入口：球员发不了（不然首页第一屏迟早变成
   * 谁都能贴的广告墙），而管理员角色本身还没做。数据结构先留着。
   *
   * 这个 App 早期球员发给全群的那些消息也没有这一栏，于是正好落在
   * 全群公告里 —— 它们本来就是发给全群的，位置没变，不用迁移。
   */
  sessionId?: string
}

/**
 * 球馆。
 *
 * 到今天为止球馆一直不是一个东西 —— 开局时手打的一段文本而已，
 * 靠 venueKey（去空白、转小写）归组，统计「这个馆打了几场、谁是第一」。
 * 那样够用了很久：算得出来的东西不需要有人维护。
 *
 * 但「这个馆在哪」算不出来。得有人填一次，然后所有人都看得到 ——
 * 那就需要一条真正的记录。
 *
 * 关键在于它怎么和历史数据接上：**key 就是 venueKey 出来的那个 key**，
 * 也就是球局里那段文本的归一化结果。所以老球局一行都不用改，
 * 打开球馆页自然就找到这条记录。没有迁移，也就没有迁移会出的事。
 *
 * 名字不存在这里：球馆叫什么，一直是「最近一次球局里的写法」，
 * 那是算出来的，存第二份只会出现两个名字打架。
 *
 * lat/lng 现在没人填。留着是因为地图迟早要做，而到那时候这条记录
 * 已经在所有人手机上了 —— 加两个数字比新建一种记录容易得多。
 */
export type Venue = {
  /** 归组 key，同时是这条记录的 id。见 venueKey() */
  key: string
  /** 地址，手打。空字符串表示还没人填 */
  address: string
  /** 备注：停车、第几号场、怎么进去 —— 地址说不清的那些 */
  note?: string
  /** 经纬度，留给以后的地图 */
  lat?: number
  lng?: number
  /**
   * 在哪个州（`src/lib/region.ts` 里那份表的 id）。
   *
   * 地区排行榜靠它分组。多数时候不用人填 —— 地址里就有州名，
   * 存的时候自动认出来（认不出来才是空）。这个字段是给认不出来的
   * 那些球馆留的人工出口：一个开在「Court 3」这种名字下、
   * 地址只写了半条路的馆，机器认不出来，人一眼就知道。
   *
   * 空 = 不知道。那个馆的常客只上全国榜，不上地区榜 ——
   * 猜错了把人放进隔壁州的榜里，比不放他进去更糟。
   */
  state?: string
  updatedAt: number
  /** 最后是谁填的（球员 id），界面上署个名 */
  updatedBy?: string | null
}

/**
 * 球群。
 *
 * 所有数据都属于某一个球群：球员、球局、比赛、排行榜。你只看得见、
 * 也只改得动自己在的那个群 —— 这一条是在数据库那层拦的，不是靠界面。
 *
 * 为什么要有这个东西：这个 App 原来假设全世界只有一个俱乐部，
 * 首页列出所有人开的局，排行榜把所有人排在一起。八个熟人时那样最省事，
 * 开放给大众之后就变成：吉隆坡的陌生人出现在你的首页上，你的球友和
 * 几千个不认识的人挤在一个榜里。
 *
 * 加入靠邀请码，不做「搜索附近球群」——
 * 球群本来就是熟人关系，谁该进来是群里的人说了算，不是搜出来的。
 */
export type Club = {
  id: string
  name: string
  /** 邀请码。念得出、打得进，所以避开了 0/O、1/I/L 这些看混的字 */
  code: string
  createdAt: number
}
