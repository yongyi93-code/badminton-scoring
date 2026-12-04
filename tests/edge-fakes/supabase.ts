/* ------------------------------------------------------------------ *
 * 够用的假 supabase client
 *
 * 只支持那几个 Edge Function 真正用到的东西：select + eq +
 * filter(列->>x) + in + order / range + maybeSingle / limit / delete、按 head 数条数、
 * insert、update、upsert（ignoreDuplicates = on conflict do nothing；不带就是整行换掉）、
 * rpc（实现由用例自己摆进 fake.rpcs）、storage.remove，外加 auth.getUser。
 *
 * 做成假的而不是连真库，是因为这些测试要钉的是**函数自己的判断**
 * （谁调得动、删了 0 行算不算成功），不是查询对不对 —— 而那正好是
 * 唯一一处没法在本机跑真 Postgres 撞出来的：它在 Deno 那一侧。
 *
 * 查询本身对不对，那一半在真 Postgres 上撞（见 supabase/*.sql 的自检）。
 * ------------------------------------------------------------------ */

type Row = Record<string, unknown>

/** 这一轮测试的库和令牌表。每条用例自己摆 */
export const fake = {
  db: {} as Record<string, Row[]>,
  /**
   * 视图：名字 → 这一刻它该是哪几行。
   *
   * 假客户端里视图不会自己跟着表变，得说一声。不说的话
   * 「删完之后视图里还剩几条」会永远是删之前那个数 —— 而这个函数
   * 返回的「还剩」正是从视图来的。
   */
  views: {} as Record<string, () => Row[]>,
  /** 令牌 → uid。查不到就是「认不出这个人」 */
  tokens: {} as Record<string, string>,
  /** 这一轮真发出去的推送 */
  pushed: [] as { endpoint: string; payload: Record<string, unknown> }[],
  /** 这一轮真从桶里删掉的路径 */
  removed: [] as string[],
  /** 让 storage.remove 报错，模拟桶那边出事 */
  storageError: null as string | null,
  /**
   * 这些表上的 delete **不报错，但一行都删不掉**。
   *
   * 这正是线上那次的形状（029）：权限不够、PostgREST 返回 0 行。
   * 没有这个开关就没法把那件事钉成一条测试。
   */
  undeletable: new Set<string>(),
  /**
   * 一次 select 最多回几行 —— PostgREST 的 max-rows（Supabase 默认 1000）。
   * 多的**悄悄截掉、不报错**。null = 不截。用来钉「函数真的翻页了」。
   */
  maxRows: null as number | null,
  /**
   * 数据库函数：名字 → 它做的事（直接改 fake.db，返回 data）。
   *
   * 由用例自己摆，因为真正的规矩在 SQL 里；这里只是让函数那一侧
   * 「调了什么、拿回什么」跑得通。
   */
  rpcs: {} as Record<string, (args: Record<string, unknown>) => unknown>,
  /** 每次 .in() 带了几个值（钉「查询没把几百个 id 塞进网址」） */
  inSizes: [] as number[],
  /** 让 update 报错（一行都不改），模拟「钱扣了之后那一下写失败」 */
  updateError: null as string | null,
  /**
   * 每次 update 真改行之前先调一下（表名）。用来模拟「读完之后、写之前
   * 别人改了这一行」—— 条件 update 该改不到。
   */
  onUpdate: null as ((table: string) => void) | null,
  /**
   * auth 那一侧：admin.createUser 开的帐号（uid → email / app_metadata / banned），
   * generateLink 发出去还没验的 magic link（hashed_token → email）。
   * verifyOtp 验通了就回一份假的会话：access_token 记进 tokens，getUser 认得。
   */
  users: {} as Record<string, { email: string; app_metadata: Row; banned: boolean }>,
  magic: {} as Record<string, string>,
}

export function createClient(_url: string, _key: string, _opts?: unknown) {
  const mk = (table: string) => {
    const eqs: [string, unknown][] = []
    const ises: [string, unknown][] = []
    const ins: [string, unknown[]][] = []
    const cmps: [string, 'lt' | 'lte' | 'gte', unknown][] = []
    const filters: [string, unknown][] = []
    let deleting = false
    let orderCol: string | null = null
    let orderAsc = true
    let span: [number, number] | null = null
    let headCount = false
    let inserting: Row[] | null = null
    let patch: Row | null = null
    let conflictCols: string[] | null = null

    const all = () => fake.views[table]?.() ?? fake.db[table] ?? []
    const rows = () =>
      all().filter(
        (r) =>
          eqs.every(([c, v]) => r[c] === v) &&
          ises.every(([c, v]) => (r[c] ?? null) === v) &&
          ins.every(([c, vs]) => vs.includes(r[c])) &&
          cmps.every(([c, op, v]) => {
            const a = Date.parse(String(r[c]))
            const b = Date.parse(String(v))
            if (!Number.isFinite(a)) return false
            return op === 'lt' ? a < b : op === 'lte' ? a <= b : a >= b
          }) &&
          filters.every(([path, v]) => {
            const m = /^(\w+)->>(.+)$/.exec(path)
            return m ? ((r[m[1]] ?? {}) as Row)[m[2]] === v : true
          }),
      )

    /** 真去删。删不动的表返回空数组而**不报错** —— 就是线上那个样子 */
    const runDelete = () => {
      const hit = rows()
      if (fake.undeletable.has(table)) return []
      fake.db[table] = (fake.db[table] ?? []).filter((r) => !hit.includes(r))
      return hit
    }

    /*
     * 写入。给了 conflictCols 就是 on conflict (…) do nothing：撞上已有的
     * 那几行跳过，**只返回真插进去的** —— PostgREST 带 ignore-duplicates
     * 时也是这样，函数靠它知道「这一次到底记了哪几行」。
     */
    const runInsert = (input: Row[]) => {
      const table_ = (fake.db[table] ??= [])
      const added: Row[] = []
      for (const r of input) {
        const dup =
          conflictCols !== null &&
          table_.some((x) => conflictCols!.every((c) => x[c] === r[c]))
        if (dup) continue
        table_.push({ ...r })
        added.push({ ...r })
      }
      return added
    }

    const runUpdate = (p: Row) => {
      if (fake.updateError) return { data: null, error: { message: fake.updateError } }
      fake.onUpdate?.(table)
      const hit = rows()
      for (const r of hit) Object.assign(r, p)
      return { data: hit, error: null }
    }

    const settle = () => {
      if (inserting) return { data: runInsert(inserting), error: null }
      if (patch) return runUpdate(patch)
      if (deleting) return { data: runDelete(), error: null }
      if (headCount) return { data: null, error: null, count: rows().length }
      let out = rows()
      if (orderCol) {
        const c = orderCol
        const dir = orderAsc ? 1 : -1
        out = [...out].sort((x, y) => dir * String(x[c]).localeCompare(String(y[c])))
      }
      if (span) out = out.slice(span[0], span[1] + 1)
      if (fake.maxRows !== null) out = out.slice(0, fake.maxRows)
      return { data: out, error: null }
    }

    const api = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) headCount = true
        return api
      },
      eq: (c: string, v: unknown) => {
        eqs.push([c, v])
        return api
      },
      /** is(列, null)：没有这一列的行也算 null（和 Postgres 一样） */
      is: (c: string, v: unknown) => {
        ises.push([c, v])
        return api
      },
      /** 时间比较：只给时间戳列用（ISO 字符串） */
      lt: (c: string, v: unknown) => {
        cmps.push([c, 'lt', v])
        return api
      },
      lte: (c: string, v: unknown) => {
        cmps.push([c, 'lte', v])
        return api
      },
      gte: (c: string, v: unknown) => {
        cmps.push([c, 'gte', v])
        return api
      },
      in: (c: string, vs: unknown[]) => {
        fake.inSizes.push(vs.length)
        ins.push([c, vs])
        return api
      },
      filter: (path: string, _op: string, v: unknown) => {
        filters.push([path, v])
        return api
      },
      order: (c: string, opts?: { ascending?: boolean }) => {
        orderCol = c
        orderAsc = opts?.ascending ?? true
        return api
      },
      range: (from: number, to: number) => {
        span = [from, to]
        return api
      },
      limit: (n: number) =>
        Promise.resolve({ data: rows().slice(0, n), error: null }),
      maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
      delete: () => {
        deleting = true
        return api
      },
      insert: (input: Row | Row[]) => {
        inserting = Array.isArray(input) ? input : [input]
        return api
      },
      update: (p: Row) => {
        patch = p
        return api
      },
      upsert: (input: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        const list = Array.isArray(input) ? input : [input]
        const cols = (opts?.onConflict ?? '').split(',').map((c) => c.trim())
        if (opts?.ignoreDuplicates) {
          inserting = list
          conflictCols = cols
          return api
        }
        /* 不带 ignoreDuplicates：撞上的那一行整个换成新的（on conflict do update） */
        const table_ = (fake.db[table] ??= [])
        for (const r of list) {
          const i = table_.findIndex((x) => cols.every((c) => x[c] === r[c]))
          if (i >= 0) table_[i] = { ...table_[i], ...r }
          else table_.push({ ...r })
        }
        return { then: (res: (x: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res) }
      },
      then: (res: (x: unknown) => unknown) => Promise.resolve(settle()).then(res),
    }
    return api
  }

  return {
    from: mk,
    rpc: async (name: string, args: Record<string, unknown>) => {
      const fn = fake.rpcs[name]
      if (!fn) return { data: null, error: { message: `no function ${name}` } }
      return { data: fn(args), error: null }
    },
    storage: {
      from: (_bucket: string) => ({
        remove: async (paths: string[]) => {
          if (fake.storageError) return { data: null, error: { message: fake.storageError } }
          fake.removed.push(...paths)
          return { data: paths.map((p) => ({ name: p })), error: null }
        },
      }),
    },
    auth: {
      admin: {
        createUser: async (a: { email: string; app_metadata?: Row }) => {
          const id = crypto.randomUUID()
          fake.users[id] = { email: a.email, app_metadata: a.app_metadata ?? {}, banned: false }
          return { data: { user: { id, email: a.email } }, error: null }
        },
        getUserById: async (id: string) => {
          const u = fake.users[id]
          return u ? { data: { user: { id, email: u.email } }, error: null } : { data: { user: null }, error: { message: 'no user' } }
        },
        updateUserById: async (id: string, a: { ban_duration?: string }) => {
          const u = fake.users[id]
          if (!u) return { data: null, error: { message: 'no user' } }
          if (a.ban_duration && a.ban_duration !== 'none') u.banned = true
          return { data: { user: { id } }, error: null }
        },
        generateLink: async (a: { type: string; email: string }) => {
          const hashed = 'h-' + crypto.randomUUID()
          fake.magic[hashed] = a.email
          return { data: { properties: { hashed_token: hashed } }, error: null }
        },
      },
      verifyOtp: async (a: { type: string; token_hash: string }) => {
        const email = fake.magic[a.token_hash]
        delete fake.magic[a.token_hash]
        const id = Object.keys(fake.users).find((k) => fake.users[k].email === email)
        if (!email || !id || fake.users[id].banned) return { data: { session: null }, error: { message: 'otp' } }
        const access = 'at-' + crypto.randomUUID()
        fake.tokens[access] = id
        return { data: { session: { access_token: access, refresh_token: 'rt-' + id } }, error: null }
      },
      getUser: async (token: string) => {
        const uid = fake.tokens[token]
        /* 停用的帐号：令牌还在也认不出（GoTrue 对 banned 的人回错） */
        return uid && !fake.users[uid]?.banned
          ? { data: { user: { id: uid } }, error: null }
          : { data: { user: null }, error: { message: 'bad token' } }
      },
    },
  }
}

/* ------------------------------------------------------------------ *
 * 销售部那三个数据库函数（036 的 sales_claim / sales_sit / sales_stand）的假身
 *
 * 照 SQL 的规矩写：认领只数自己领的（assigned = false），满了 'full'，
 * 不在池里 / 不是这个办公室 'taken'，认领时清掉上一个持有人留下的字段；
 * 坐下先放掉这个人在任何办公室的旧座位（出勤记 'moved'），目标座位被别人
 * 占着就 'taken' 而旧座位不动；站起来删座位、关出勤。now() 用 Date.now()，
 * 测试里假时钟拨到哪就是哪。用例里 fake.rpcs = { ...salesRpcs } 摆上。
 * ------------------------------------------------------------------ */
const nowIso = () => new Date(Date.now()).toISOString()
const tbl = (name: string) => (fake.db[name] ??= [])

export const salesRpcs: Record<string, (args: Record<string, unknown>) => unknown> = {
  sales_claim: (a) => {
    const { p_uid, p_office, p_lead, p_max } = a as {
      p_uid: string
      p_office: string
      p_lead: string
      p_max: number
    }
    const leads = tbl('sales_leads')
    const n = leads.filter(
      (l) => l.office_id === p_office && l.holder === p_uid && l.state === 'held' && l.assigned === false,
    ).length
    if (n >= p_max) return 'full'
    const l = leads.find((x) => x.id === p_lead && x.office_id === p_office && x.state === 'pool')
    if (!l) return 'taken'
    const now = nowIso()
    Object.assign(l, {
      state: 'held',
      holder: p_uid,
      claimed_at: now,
      last_touch: now,
      assigned: false,
      result: null,
      result_at: null,
      follow_on: null,
      appt_at: null,
    })
    tbl('sales_events').push({ office_id: p_office, lead_id: p_lead, uid: p_uid, kind: 'claim', at: now })
    return 'ok'
  },
  /* 和 036 的 sales_claim_next 一样：没人拿过的先、新的先；自己拿过的不再发给自己 */
  sales_claim_next: (a) => {
    const { p_uid, p_office, p_max } = a as { p_uid: string; p_office: string; p_max: number }
    const leads = tbl('sales_leads')
    const n = leads.filter(
      (l) =>
        l.office_id === p_office && l.holder === p_uid && l.state === 'held' && l.assigned === false && l.result !== 'appt',
    ).length
    if (n >= p_max) return 'full'
    const mine = new Set(tbl('sales_lead_agents').filter((x) => x.uid === p_uid).map((x) => x.lead_id))
    const t = (v: unknown) => Date.parse(String(v ?? '')) || 0
    const l = leads
      .filter((x) => x.office_id === p_office && x.state === 'pool' && !x.purged && !mine.has(x.id))
      .sort((x, y) => Number(!!x.ever_claimed) - Number(!!y.ever_claimed) || t(y.received_at) - t(x.received_at))[0]
    if (!l) return 'empty'
    const now = nowIso()
    Object.assign(l, {
      state: 'held',
      holder: p_uid,
      claimed_at: now,
      last_touch: now,
      ever_claimed: true,
      assigned: false,
      result: null,
      result_at: null,
      follow_on: null,
      appt_at: null,
    })
    tbl('sales_lead_agents').push({ lead_id: l.id, uid: p_uid, office_id: p_office, first_at: now })
    tbl('sales_events').push({ office_id: p_office, lead_id: l.id, uid: p_uid, kind: 'claim', at: now })
    return l.id
  },
  sales_sit: (a) => {
    const { p_uid, p_office, p_seat } = a as { p_uid: string; p_office: string; p_seat: number }
    const seats = tbl('sales_seats')
    if (seats.some((s) => s.office_id === p_office && s.seat === p_seat && s.uid !== p_uid)) return 'taken'
    const now = nowIso()
    fake.db.sales_seats = seats.filter((s) => s.uid !== p_uid)
    for (const r of tbl('sales_attendance')) {
      if (r.uid === p_uid && r.stood_at == null) Object.assign(r, { stood_at: now, reason: 'moved' })
    }
    fake.db.sales_seats.push({
      office_id: p_office,
      seat: p_seat,
      uid: p_uid,
      sat_at: now,
      last_seen: now,
      last_active: now,
    })
    tbl('sales_attendance').push({ office_id: p_office, uid: p_uid, sat_at: now, stood_at: null, reason: null })
    return 'ok'
  },
  sales_stand: (a) => {
    const { p_uid, p_reason } = a as { p_uid: string; p_reason: string }
    const now = nowIso()
    fake.db.sales_seats = tbl('sales_seats').filter((s) => s.uid !== p_uid)
    for (const r of tbl('sales_attendance')) {
      if (r.uid === p_uid && r.stood_at == null) Object.assign(r, { stood_at: now, reason: p_reason })
    }
    return null
  },
}
