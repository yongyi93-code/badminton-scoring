import type { Match } from '@/types'

/*
 * 金币规则的固定账本：6 场比赛，覆盖
 * 普通赢、碾压、太快、加注输、重复对打（同一组人在同一球局再赢）。
 *
 * 期望值不是从被测代码里算出来的 —— 它们是在规则还住在 src/lib/avatar.ts
 * 的时候，用原来那份 replayMatches 跑出来、抄成字面量的
 * （见 tests/coins-shared.test.ts）。
 */
const T0 = 1_700_000_000_000
const MIN = 60_000

const base = (
  n: number,
  teamA: string[],
  teamB: string[],
  games: [number, number][],
  extra: Partial<Match> = {},
): Match => ({
  id: `m${n}`,
  sessionId: 's1',
  courtIndex: null,
  type: 'doubles',
  teamA,
  teamB,
  games: games.map(([a, b]) => ({ a, b, points: null, serveInit: null })),
  status: 'done',
  seq: n,
  startedAt: T0 + n * 20 * MIN,
  firstPointAt: T0 + n * 20 * MIN,
  lastPointAt: T0 + n * 20 * MIN + 10 * MIN,
  endedAt: T0 + n * 20 * MIN + 11 * MIN,
  ...extra,
})

export const COIN_FIXTURE: Match[] = [
  // m1 普通赢：a,b 赢 c,d（21:15、21:18，不算碾压）
  base(1, ['a', 'b'], ['c', 'd'], [[21, 15], [21, 18]]),
  // m2 碾压：a,b 赢 e,f（21:5、21:8）
  base(2, ['a', 'b'], ['e', 'f'], [[21, 5], [21, 8]]),
  // m3 太快：c,d 赢 e,f，但从第一分到最后一分才一分钟
  base(3, ['c', 'd'], ['e', 'f'], [[21, 15], [21, 17]], {
    lastPointAt: T0 + 3 * 20 * MIN + MIN,
  }),
  // m4 加注输：e,f 赢，a,b 每人手上有 90 币，各扣 60
  base(4, ['a', 'b'], ['e', 'f'], [[18, 21], [19, 21]], {
    staked: true,
    stakeBy: 'a',
    stakeOk: ['b', 'e', 'f'],
  }),
  // m5、m6 重复：c,d 在同一球局又赢 e,f（m3 算第 0 次，这两场是第 1、2 次）
  base(5, ['c', 'd'], ['e', 'f'], [[21, 15], [21, 17]]),
  base(6, ['c', 'd'], ['e', 'f'], [[21, 16], [21, 18]]),
]
