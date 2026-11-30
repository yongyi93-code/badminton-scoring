import { beforeEach, describe, expect, it, vi } from 'vitest'

/* ------------------------------------------------------------------ *
 * src/lib/wallet.ts 里真跑的那几段（supabase 换成假的）
 *
 *   · fetchWalletOpen：服务端说开 / 关 / 函数不存在 / 断网，各自落到哪
 *   · 没开张时 settleMatch / claimOpening 一个请求都不发（不白叫 404）
 *   · fetchMyEntries 翻页读全了；补结从开户那一笔的 upTo 算起
 * ------------------------------------------------------------------ */

const sb = vi.hoisted(() => ({
  rpc: { data: null as unknown, error: null as null | { code?: string; message: string } },
  rpcThrows: false,
  invoked: [] as string[],
  rows: [] as Record<string, unknown>[],
  maxRows: 1000,
  store: new Map<string, string>(),
}))

vi.hoisted(() => {
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => sb.store.get(k) ?? null,
    setItem: (k: string, v: string) => void sb.store.set(k, v),
    removeItem: (k: string) => void sb.store.delete(k),
  }
})

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: async () => {
      if (sb.rpcThrows) throw new TypeError('Failed to fetch')
      return sb.rpc
    },
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
    functions: {
      invoke: async (name: string) => {
        sb.invoked.push(name)
        return { data: { entries: [] }, error: null }
      },
    },
    from: () => {
      let span: [number, number] = [0, 999]
      const q = {
        select: () => q,
        order: () => q,
        range: (a: number, b: number) => {
          span = [a, b]
          return q
        },
        then: (res: (x: unknown) => unknown) =>
          Promise.resolve({
            data: sb.rows.slice(span[0], Math.min(span[1] + 1, span[0] + sb.maxRows)),
            error: null,
          }).then(res),
      }
      return q
    },
  },
}))
vi.mock('@/lib/sync', () => ({ flushNow: async () => {} }))
vi.mock('@/lib/errorlog', () => ({ report: async () => {} }))

import {
  claimOpening,
  fetchMyEntries,
  fetchWalletOpen,
  setWalletOpen,
  settleMatch,
  walletOpen,
} from '@/lib/wallet'

beforeEach(() => {
  sb.rpc = { data: null, error: null }
  sb.rpcThrows = false
  sb.invoked = []
  sb.rows = []
  sb.maxRows = 1000
  sb.store.clear()
  setWalletOpen('unknown')
})

describe('fetchWalletOpen', () => {
  it('服务端说 true：open，并记在本机', async () => {
    sb.rpc = { data: true, error: null }
    expect(await fetchWalletOpen()).toBe('open')
    expect(walletOpen()).toBe('open')
    expect(sb.store.get('rally.walletOpen')).toBe('1')
  })

  it('服务端说 false：closed，并清掉本机记的', async () => {
    setWalletOpen('open')
    sb.rpc = { data: false, error: null }
    expect(await fetchWalletOpen()).toBe('closed')
    expect(sb.store.has('rally.walletOpen')).toBe(false)
  })

  /* 033 还没跑：函数不存在 —— 和「没开张」一样，照旧用本地金币 */
  it('函数不存在（PGRST202）：closed', async () => {
    sb.rpc = { data: null, error: { code: 'PGRST202', message: 'not found' } }
    expect(await fetchWalletOpen()).toBe('closed')
  })

  it('断网 / 5xx：不动 —— 本机见过开张就还是 open，没见过就是 unknown', async () => {
    sb.rpcThrows = true
    expect(await fetchWalletOpen()).toBe('unknown')
    setWalletOpen('open')
    expect(await fetchWalletOpen()).toBe('open')
    sb.rpcThrows = false
    sb.rpc = { data: null, error: { code: '', message: 'bad gateway' } }
    expect(await fetchWalletOpen()).toBe('open')
  })
})

describe('没开张时不叫结算 / 认领', () => {
  it('closed / unknown：一个请求都不发', async () => {
    setWalletOpen('closed')
    await settleMatch('m1')
    await claimOpening('p1')
    setWalletOpen('unknown')
    await settleMatch('m1')
    await claimOpening('p1')
    expect(sb.invoked).toEqual([])
  })

  it('open：照常叫', async () => {
    setWalletOpen('open')
    await settleMatch('m1')
    await claimOpening('p1')
    expect(sb.invoked).toEqual(['wallet-settle', 'wallet-claim'])
  })
})

describe('fetchMyEntries', () => {
  const at = (ms: number) => new Date(ms).toISOString()

  it('流水多过一页：翻页读全了', async () => {
    sb.maxRows = 2
    sb.rows = [1, 2, 3, 4, 5].map((i) => ({ ref: `r${i}`, created_at: at(i * 1000), note: null }))
    const { refs, firstAt } = await fetchMyEntries()
    expect([...refs]).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])
    expect(firstAt).toBe(1000)
  })

  /*
   * 上线脚本的开户那一笔是 --apply 那一刻写的，upTo = start_at。start_at 到
   * --apply 之间打完的场次那时没记，补结得从 upTo 算起才够得着它们。
   */
  it('补结从开户那一笔的 upTo 算起（早于它写进账本的时间）', async () => {
    sb.rows = [
      { ref: 'opening:p1', created_at: at(9000), note: { playerId: 'p1', upTo: 5000 } },
      { ref: 'm1:p1@9500', created_at: at(9500), note: { matchId: 'm1' } },
    ]
    expect((await fetchMyEntries()).firstAt).toBe(5000)
  })
})
