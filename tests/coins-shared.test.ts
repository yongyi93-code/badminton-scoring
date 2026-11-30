import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { balanceOf, levelIndexOf, replayMatches } from '../supabase/functions/_shared/coins'
import { COIN_FIXTURE } from './coins-shared.fixture'

/* ------------------------------------------------------------------ *
 * 金币规则搬进 supabase/functions/_shared 之后
 *
 * 服务端（Deno 的边缘函数）要跑和 App 一模一样的算账代码，所以那份
 * 代码住在 _shared 里，App 的 src/lib/avatar.ts、ranking.ts 只是转出口。
 *
 * 这里钉两件事：
 *   1. 它自己不引用 _shared 以外的任何东西（Deno 解析不了 `@/` 别名，
 *      也带不动 i18n、装扮素材那些）
 *   2. 算出来的账和**搬家之前**那份代码算的一模一样。
 *      期望值不是拿 App 那边的函数现算的 —— 那就成了拿它自己对它自己。
 *      它们是搬家前用原来的 replayMatches 跑同一份账本、把每场的
 *      impacts 抄下来的字面量。
 * ------------------------------------------------------------------ */

const EXPECTED: Record<string, {
  winner: 'A' | 'B'
  upset: boolean
  blowout: boolean
  tooQuick: boolean
  repeats: number
  staked: boolean
  impacts: {
    playerId: string
    won: boolean
    delta: number
    mmrBefore: number
    mmrAfter: number
    coins: number
  }[]
}> = {
  m1: {
    winner: 'A', upset: false, blowout: false, tooQuick: false, repeats: 0, staked: false,
    impacts: [
      { playerId: 'a', won: true, delta: 10, mmrBefore: 0, mmrAfter: 10, coins: 30 },
      { playerId: 'b', won: true, delta: 10, mmrBefore: 0, mmrAfter: 10, coins: 30 },
      { playerId: 'c', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
      { playerId: 'd', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
    ],
  },
  m2: {
    winner: 'A', upset: false, blowout: true, tooQuick: false, repeats: 0, staked: false,
    impacts: [
      { playerId: 'a', won: true, delta: 20, mmrBefore: 10, mmrAfter: 30, coins: 60 },
      { playerId: 'b', won: true, delta: 20, mmrBefore: 10, mmrAfter: 30, coins: 60 },
      { playerId: 'e', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
      { playerId: 'f', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
    ],
  },
  m3: {
    winner: 'A', upset: false, blowout: false, tooQuick: true, repeats: 0, staked: false,
    impacts: [
      { playerId: 'c', won: true, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
      { playerId: 'd', won: true, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
      { playerId: 'e', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
      { playerId: 'f', won: false, delta: 0, mmrBefore: 0, mmrAfter: 0, coins: 0 },
    ],
  },
  m4: {
    winner: 'B', upset: true, blowout: false, tooQuick: false, repeats: 0, staked: true,
    impacts: [
      { playerId: 'e', won: true, delta: 20, mmrBefore: 0, mmrAfter: 20, coins: 60 },
      { playerId: 'f', won: true, delta: 20, mmrBefore: 0, mmrAfter: 20, coins: 60 },
      { playerId: 'a', won: false, delta: -20, mmrBefore: 30, mmrAfter: 10, coins: -60 },
      { playerId: 'b', won: false, delta: -20, mmrBefore: 30, mmrAfter: 10, coins: -60 },
    ],
  },
  m5: {
    winner: 'A', upset: true, blowout: false, tooQuick: false, repeats: 1, staked: false,
    impacts: [
      { playerId: 'c', won: true, delta: 20, mmrBefore: 0, mmrAfter: 20, coins: 30 },
      { playerId: 'd', won: true, delta: 20, mmrBefore: 0, mmrAfter: 20, coins: 30 },
      { playerId: 'e', won: false, delta: -10, mmrBefore: 20, mmrAfter: 10, coins: 0 },
      { playerId: 'f', won: false, delta: -10, mmrBefore: 20, mmrAfter: 10, coins: 0 },
    ],
  },
  m6: {
    winner: 'A', upset: false, blowout: false, tooQuick: false, repeats: 2, staked: false,
    impacts: [
      { playerId: 'c', won: true, delta: 10, mmrBefore: 20, mmrAfter: 30, coins: 30 },
      { playerId: 'd', won: true, delta: 10, mmrBefore: 20, mmrAfter: 30, coins: 30 },
      { playerId: 'e', won: false, delta: -10, mmrBefore: 10, mmrAfter: 0, coins: 0 },
      { playerId: 'f', won: false, delta: -10, mmrBefore: 10, mmrAfter: 0, coins: 0 },
    ],
  },
}

describe('_shared/coins', () => {
  it('has no imports outside _shared', () => {
    const src = readFileSync(
      new URL('../supabase/functions/_shared/coins.ts', import.meta.url),
      'utf8',
    )
    const paths = [...src.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s*['"]([^'"]+)['"]/gm)].map(
      (m) => m[1],
    )
    for (const p of paths) expect(p.startsWith('./')).toBe(true)
  })

  it('matches the numbers the app produced before the move', () => {
    const { outcomes } = replayMatches(COIN_FIXTURE)
    expect([...outcomes.keys()]).toEqual(Object.keys(EXPECTED))
    for (const [id, want] of Object.entries(EXPECTED)) {
      const got = outcomes.get(id)!
      expect(got).toMatchObject({
        matchId: id,
        winner: want.winner,
        upset: want.upset,
        blowout: want.blowout,
        tooQuick: want.tooQuick,
        repeats: want.repeats,
        staked: want.staked,
      })
      expect(got.impacts).toEqual(want.impacts)
    }
  })

  it('takes 60 coins from each staked loser', () => {
    const { outcomes } = replayMatches(COIN_FIXTURE)
    const losers = outcomes.get('m4')!.impacts.filter((i) => !i.won)
    expect(losers.map((i) => i.coins)).toEqual([-60, -60])
  })

  it('keeps the running totals', () => {
    const { progress } = replayMatches(COIN_FIXTURE)
    // a、b：30 + 60 − 60 = 30 币；e、f：加注赢 60
    expect(progress.get('a')!.coins).toBe(30)
    expect(progress.get('e')!.coins).toBe(60)
    expect(progress.get('c')!.mmr).toBe(30)
  })

  it('works out the balance and the level index', () => {
    expect(balanceOf({ spent: 40 }, 100)).toBe(60)
    expect(balanceOf(undefined, 100)).toBe(100)
    expect(balanceOf({ spent: 500 }, 100)).toBe(0)
    expect(levelIndexOf(0)).toBe(0)
    expect(levelIndexOf(49)).toBe(0)
    expect(levelIndexOf(50)).toBe(1)
    expect(levelIndexOf(700)).toBe(7)
    expect(levelIndexOf(5000)).toBe(7)
    expect(levelIndexOf(-5)).toBe(0)
  })
})
