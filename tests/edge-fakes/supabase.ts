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
  /** 让 update 报错（一行都不改），模拟「钱扣了之后那一下写失败」 */
  updateError: null as string | null,
}

export function createClient(_url: string, _key: string) {
  const mk = (table: string) => {
    const eqs: [string, unknown][] = []
    const ins: [string, unknown[]][] = []
    const filters: [string, unknown][] = []
    let deleting = false
    let orderCol: string | null = null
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
          ins.every(([c, vs]) => vs.includes(r[c])) &&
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
        out = [...out].sort((x, y) => String(x[c]).localeCompare(String(y[c])))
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
      in: (c: string, vs: unknown[]) => {
        ins.push([c, vs])
        return api
      },
      filter: (path: string, _op: string, v: unknown) => {
        filters.push([path, v])
        return api
      },
      order: (c: string) => {
        orderCol = c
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
      getUser: async (token: string) => {
        const uid = fake.tokens[token]
        return uid
          ? { data: { user: { id: uid } }, error: null }
          : { data: { user: null }, error: { message: 'bad token' } }
      },
    },
  }
}
