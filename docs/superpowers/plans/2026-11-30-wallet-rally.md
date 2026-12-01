# Plan A — Shared Wallet (RALLY side) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every RALLY account one server-kept coin wallet that RALLY matches pay into, the RALLY shop and the office shop spend from, and property offices pay verified sales into.

**Architecture:** A ledger table in RALLY's Supabase (`wallet_entries`, one row per coin movement, unique on `(source, ref)`), written only by Edge Functions with the service key. Clients and office computers read their balance and call functions; they never write coins. The coin rules that today run only on the phone (`replayMatches` in `src/lib/avatar.ts`) move into `supabase/functions/_shared/` so the phone and the server run the same code.

**Tech Stack:** Supabase (Postgres + RLS, Deno Edge Functions, `npm:@supabase/supabase-js@2`), React 19 + Vite + TypeScript, vitest with the existing edge fakes (`tests/edge-fakes/`).

**Repository:** `yongyi93-code/badminton-scoring` (RALLY). Work on a branch there; this plan file lives in the office repo only for reference — copy it into RALLY's `docs/` when you start.

**Spec:** `docs/superpowers/specs/2026-11-30-office-world-v1-design.md` (office repo).

## Global Constraints

- Coins cannot be cashed out and cannot be transferred between people. No function in this plan moves coins from one account to another.
- Only Edge Functions using the service key write `wallet_entries`, `owned_items`, `offices`, `office_layouts`. RLS gives clients read access to their own rows only. No service key in any trigger definition, file in the repo, or the front end (see `supabase/019-drop-session-webhook.sql` for why).
- A match pays when it is recorded — no opponent confirmation needed (owner's decision). Coin rules stay exactly as today: `WIN_COINS = 30`, blowout ×2, stake ×2 and stake loss `STAKE_COIN_LOSS`, `repeatFactor`, `tooQuick` → 0.
- "Recorded means final": voiding or deleting a match writes one reversing entry for that match only; later matches are not recomputed.
- Matches that ended before the wallet start time (`wallet_config.start_at`) are covered by the opening balance and never settled again.
- Opening balance per player = `max(0, coins − spent)` exactly as `balanceOf` computes it today, summed over all of an account's players (all clubs). Nobody's number goes down at launch.
- Only players with an `ownerId` earn into a wallet. A player claimed later gets an opening entry for their balance at claim time.
- Levels / `minLevel` still come from RALLY MMR only.
- Office coin amounts and the monthly cap live in `wallet_config`, not in code. Owner's values: `office_sale` 300, `office_convert` 1000, `office_commission_pct` 50 (coins = floor(commission RM × 50 / 100)), `office_monthly_cap` JSON `null` = no cap (a number still works if set later).
- Monthly cap is counted in Malaysia time (UTC+8).
- Existing tests must stay green; every new function gets tests in the style of `tests/notify-auth.test.ts` (real function source, fake `npm:` deps).

## Review Focus

- Two phones settle the same match at the same moment → exactly one entry per player (unique `(source, ref)`; insert with `on conflict do nothing`). Test in Task 3.
- Two buys from the same account at the same moment with balance for only one → one succeeds, one gets "not enough coins"; balance never below 0. Test in Task 5.
- A match voided, then un-voided (edited back) → coins return once, not twice (refs `…:void` and `…:unvoid` are both one-shot; a second void after an unvoid is out of scope, see Task 3 note). Test in Task 3.
- An office reports the same row every night → paid once per row and kind. Test in Task 7.
- Month rollover at 00:00 Malaysia time (= 16:00 UTC previous day) → the cap resets at the right moment. Test in Task 7.

---

### Task 1: Move the coin rules into `_shared`

**Files:**
- Create: `supabase/functions/_shared/coins.ts`
- Modify: `src/lib/avatar.ts`, `src/lib/ranking.ts` (re-export instead of define)
- Test: `tests/coins-shared.test.ts`

**Interfaces:**
- Produces (from `supabase/functions/_shared/coins.ts`): `replayMatches(matches: Match[]): { progress: Map<string, Progress>; outcomes: Map<string, MatchOutcome> }`, `balanceOf(avatar: {spent?: number} | undefined, coins: number): number`, `levelIndexOf(mmr: number): number`, and the constants/types `replayMatches` needs (`WIN_COINS`, `STAKE_COIN_LOSS`, `Match`, `MatchImpact`, `MatchOutcome`, `Progress`). `MatchImpact.coins` is signed (stake losses are negative).
- `src/lib/avatar.ts` and `src/lib/ranking.ts` re-export these names so no other file changes.

- [ ] **Step 1: Write the failing test** — `tests/coins-shared.test.ts`:
  - `it('has no imports outside _shared')`: read the file text, assert every `import … from '…'` path starts with `./`.
  - `it('matches the app')`: build 6 fixture matches (one normal win, one blowout, one tooQuick, one staked loss, two repeats); assert `replayMatches` from `_shared/coins.ts` returns per-match `impacts` deep-equal to `replayMatches` imported from `@/lib/avatar`, and that the staked loser's `coins` is `-60`.
- [ ] **Step 2: Run** `npx vitest run tests/coins-shared.test.ts` — Expected: FAIL (file missing).
- [ ] **Step 3: Move** `replayMatches` and everything it calls (`chronological`, `decidedMatches`, `matchWinnerBySets`, `isBlowout`, `tooQuick`, `scoringSpan`, `repeatFactor`, `matchupKey`, stake helpers, `levelOf`'s threshold math as `levelIndexOf`) into `_shared/coins.ts`. Nothing from `i18n` or `dressup` goes there; `tierName` and display text stay in `avatar.ts`. Add `supabase/functions/_shared` to `tsconfig.json` `include`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Move coin rules into supabase/functions/_shared so the server runs the same code"`

### Task 2: Wallet tables and policies

**Files:**
- Create: `supabase/033-wallet.sql`
- Test: `tests/wallet-sql.test.ts`

**Interfaces:**
- Produces tables:
  - `wallet_entries(id bigserial pk, uid uuid not null references auth.users on delete cascade, amount integer not null, source text not null check (source in ('opening_balance','rally_match','office_sale','office_convert','office_commission','spend_shop')), ref text not null, note jsonb, created_at timestamptz not null default now(), unique (source, ref))`
  - view `wallet_balances(uid, balance)` = `sum(amount)` per uid (security_invoker, so RLS applies)
  - `shop_catalog(item_id text pk, app text not null check (app in ('rally','office')), price integer not null check (price >= 0), min_level integer not null default 0, active boolean not null default true)`
  - `owned_items(uid uuid references auth.users on delete cascade, item_id text references shop_catalog, player_id text, bought_at timestamptz default now(), unique nulls not distinct (uid, item_id, player_id))`
  - `offices(id text pk, owner_uid uuid unique not null references auth.users on delete cascade, key_hash text not null unique, created_at timestamptz default now())`
  - `office_layouts(uid uuid pk references auth.users on delete cascade, layout jsonb not null default '[]', updated_at timestamptz default now())`
  - `wallet_config(key text pk, value jsonb not null)` seeded with `start_at` (set when deploying), `office_sale` 300, `office_convert` 1000, `office_commission_pct` 50, `office_monthly_cap` null (no cap)
  - SQL function `wallet_spend(p_uid uuid, p_amount int, p_ref text, p_note jsonb) returns boolean`: takes `pg_advisory_xact_lock(hashtext(p_uid::text))`, returns false when balance < amount, otherwise inserts a `spend_shop` entry. `security definer`, executable by `service_role` only.

- [ ] **Step 1: Write the failing test** — `tests/wallet-sql.test.ts` checks the SQL text the same way other repo tests read SQL files: RLS enabled on all six tables; `wallet_entries`, `owned_items`, `office_layouts` have a `select` policy `using (uid = auth.uid())` and **no** insert/update/delete policy; `offices`, `wallet_config`, `shop_catalog` have no client write policy; `wallet_spend` is revoked from `public`, `anon`, `authenticated`; the file is re-runnable (`if not exists` / `create or replace`).
- [ ] **Step 2: Run** `npx vitest run tests/wallet-sql.test.ts` — Expected: FAIL.
- [ ] **Step 3: Write** `supabase/033-wallet.sql` with a header in the repo's style (what it is, "paste into SQL Editor, safe to re-run").
- [ ] **Step 4: Run** the test — Expected: PASS. Then run the file once against a **test** Supabase project (not production) and record the date in the header.
- [ ] **Step 5: Commit** `git commit -m "Wallet: ledger, catalog, owned items, offices, layouts"`

### Task 3: `wallet-settle` — pay a match into wallets

**Files:**
- Create: `supabase/functions/wallet-settle/index.ts`
- Test: `tests/wallet-settle.test.ts`

**Interfaces:**
- Consumes: `replayMatches` (Task 1), tables (Task 2).
- Produces: `POST /functions/v1/wallet-settle` body `{ matchId: string }`, caller's JWT required. Response `{ entries: { uid: string; amount: number; ref: string }[] }` (only rows inserted by this call).

Behaviour: find the match record and its `club_id`; caller must be a member of that club (reuse the membership check the other functions use); match must have `endedAt >= start_at`. Load all non-deleted match records of the club, `replayMatches`, take `outcomes.get(matchId).impacts`. For each impact with `coins !== 0` whose player record has an `ownerId`: insert `rally_match` entry `ref = "<matchId>:<playerId>"`, `amount = impact.coins`. If the match record is `deleted` or voided: for each existing `<matchId>:<playerId>` entry insert `ref = "<matchId>:<playerId>:void"`, `amount = −original`. If a voided match is restored, insert `…:unvoid` with the original amount. (A second void after an unvoid is not handled in v1; log it to `errors`.)

- [ ] **Step 1: Write the failing tests** (edge fakes, like `tests/notify-auth.test.ts`):
  - `401` without a token; `403` for a caller not in the club; no entries written in either case.
  - normal win → winner's owner gets `+30`, loser gets no row.
  - called twice → still one row per player (second call returns `entries: []`).
  - staked loss → loser's owner `−60`.
  - `tooQuick` match → no rows.
  - match ended before `start_at` → no rows.
  - player without `ownerId` → no row for them.
  - void after settle → one `…:void` row `−30`; calling again adds nothing.
- [ ] **Step 2: Run** `npx vitest run tests/wallet-settle.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `supabase/functions/wallet-settle/index.ts`, finding the service key the same way `delete-me` does; inserts use `on conflict (source, ref) do nothing`.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "wallet-settle: pay finished matches into owners' wallets"`

### Task 4: RALLY app uses the wallet

**Files:**
- Create: `src/lib/wallet.ts`, `src/store/useWallet.ts`
- Modify: the place that ends / voids / restores a match (where `notifyNewSession`-style calls live), `src/components/Avatar.tsx` and wherever `balanceOf` is shown
- Test: `tests/wallet-client.test.ts`

**Interfaces:**
- Consumes: `wallet-settle` (Task 3), `wallet_balances` view (Task 2).
- Produces: `settleMatch(matchId: string): Promise<void>` (fire-and-forget, errors go to `errorlog`), `unsettledMatchIds(matches: Match[], myPlayerIds: Set<string>, settledRefs: Set<string>, startAt: number): string[]`, `useWallet(): { balance: number | null; refresh(): Promise<void> }`.

- [ ] **Step 1: Write the failing tests**: `unsettledMatchIds` returns only my players' decided matches with `endedAt >= startAt` and no `<matchId>:<playerId>` in `settledRefs`; ending a match calls `settleMatch` once; voiding calls it once.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**: call `settleMatch` after a match ends, is voided or restored; on app start (logged in) read my entries' refs and settle `unsettledMatchIds(...)` (catch-up for phones that were offline). Everywhere the app shows the coin balance, show `useWallet().balance` when logged in; fall back to today's `balanceOf` only when logged out.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "App: coins come from the wallet"`

### Task 5: `wallet-buy` and the catalog

**Files:**
- Create: `supabase/functions/wallet-buy/index.ts`, `scripts/catalog-sql.ts`, `supabase/034-catalog-rally.sql` (generated)
- Modify: the RALLY shop buy action (`src/components/Avatar.tsx` buy path)
- Test: `tests/wallet-buy.test.ts`, `tests/catalog-sql.test.ts`

**Interfaces:**
- Consumes: `wallet_spend`, `shop_catalog`, `owned_items` (Task 2), `replayMatches`/`levelIndexOf` (Task 1).
- Produces: `POST wallet-buy` body `{ itemId: string; playerId?: string }` with JWT → `200 { balance }` | `402 { error: 'money' }` | `403 { error: 'level' | 'not-yours' }` | `409 { error: 'owned' }` | `404 { error: 'item' }`. Shared helper `buyFor(uid: string, itemId: string, playerId: string | null): Promise<Response>` in `_shared/buy.ts` (reused by Task 7).

Behaviour: catalog row must be `active`. `app = 'rally'` needs `playerId` whose `ownerId` is the caller, and `levelIndexOf(mmr of that player) >= min_level`. Spend via `wallet_spend(uid, price, ref = "<uid>:<itemId>:<playerId or ''>")`; on success insert `owned_items`; for RALLY items also add the id to that player's avatar record `owned` list so the existing dress-up screen keeps working.

- [ ] **Step 1: Write the failing tests**: price 0 starter items are not in the catalog SQL (they're free); every priced `SHOP_ITEMS`/`DRESS_ITEMS` id is; buy with enough coins → balance down by price and item owned; not enough → `402`, no rows; already owned → `409`; level too low → `403 level`; someone else's player → `403 not-yours`; two concurrent buys with balance for one → one `200`, one `402`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the generator (`npx tsx scripts/catalog-sql.ts > supabase/034-catalog-rally.sql`), the function, and switch the app's buy button to call it (show the `402`/`403` reasons with the existing texts).
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "wallet-buy: shop purchases spend from the wallet"`

### Task 6: Opening balances and claims

**Files:**
- Create: `supabase/functions/_shared/opening.ts`, `scripts/wallet-opening.ts`, `supabase/functions/wallet-claim/index.ts`
- Modify: the claim-a-player flow (where `ownerId` gets set) to call `wallet-claim`
- Test: `tests/wallet-opening.test.ts`

**Interfaces:**
- Produces: `openingBalances(players: {id: string; ownerId?: string|null}[], matchesByClub: Map<string, Match[]>, avatars: Map<string, {spent?: number}>, upTo: number): Map<string /*uid*/, { amount: number; perPlayer: Record<string, number> }>`; script `node scripts/wallet-opening.ts [--apply]` (dry run by default, prints per-account totals, needs `SUPABASE_URL` and the secret key in the shell, never in a file); `POST wallet-claim { playerId }` with JWT.

Behaviour: per player `max(0, coins − spent)` using only matches with `endedAt < upTo`, summed per owner. Entries are `opening_balance` with `ref = "opening:<playerId>"`. `wallet-claim` (caller must now be that player's `ownerId`) writes the same entry using all matches up to now — `wallet-settle` skipped this player while unowned, so nothing is counted twice.

- [ ] **Step 1: Write the failing tests**: one account with players in two clubs → sum; spent > earned → 0 for that player; unowned player → not in the map; matches after `upTo` ignored; running `--apply` twice → no duplicates; `wallet-claim` by a non-owner → `403`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` — Expected: PASS. Run the script **dry** against production and send the owner the totals (number of accounts, biggest balance, total coins) before anyone runs `--apply`.
- [ ] **Step 5: Commit** `git commit -m "Opening balances: today's coins move into the wallet"`

### Task 7: Office functions

**Files:**
- Create: `supabase/functions/office-register/index.ts`, `supabase/functions/office-earn/index.ts`, `supabase/functions/office-wallet/index.ts`, `supabase/035-catalog-office.sql`
- Test: `tests/office-functions.test.ts`

**Interfaces:**
- Consumes: `buyFor` (Task 5), tables (Task 2).
- Produces (the office repo's Plan B calls exactly these):
  - `POST office-register` with the owner's JWT → `200 { officeId, key }` (key: 32 random bytes, base64url, shown once; only `sha256(key)` stored) | `409 { error: 'has-office' }`.
  - `POST office-earn` header `x-office-key`, body `{ events: { rowId: string; kind: 'sale'|'convert'|'commission'; amount?: number }[] }` (`amount` = commission in RM, required for `commission`, finite, > 0, ≤ 1,000,000, else dropped) → `200 { credited: number; capped: number; balance: number }` | `401`.
  - `GET office-wallet` header `x-office-key` → `{ balance, catalog: {itemId, price}[] /* app='office', active */, owned: string[], layout: unknown[] }`.
  - `POST office-wallet` header `x-office-key`, body `{ buy: itemId }` → same codes as `wallet-buy`; or `{ layout: { itemId: string; x: number; z: number; floor: 0|1; rot: number }[] }` → `200` | `400 { error: 'not-owned', itemId }`.
  - `035-catalog-office.sql` seeds the office item ids listed in Plan B Task 5 with their prices.

Behaviour of `office-earn`: sale/convert amounts from `wallet_config`, `ref = "<officeId>:<rowId>:<kind>"`; commission = `floor(amount × pct / 100)` and pays only the difference over what that row already got (`ref = "<officeId>:<rowId>:commission:<target>"`, never takes back); if `office_monthly_cap` is not null, sum this owner's `office_*` entries in the current Malaysia month and pay only up to it, count the rest as `capped` (no row, so it can be paid next month only if reported again — the office reports all OK rows every time, so it will be). At most 200 events per call.

- [ ] **Step 1: Write the failing tests**: register twice → `409`; bad key → `401`; same event twice → paid once; null cap → 12 sales all credited; numeric cap 3000 with 11 sales of 300 → `credited: 3000, capped: 300`; commission 20000 → 10000, grows to 30000 → +5000, drops → 0; an entry at 23:59 MYT on the 31st and one at 00:01 MYT on the 1st fall in different months; buy/office layout with an unowned item → `400 not-owned`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Office functions: register, earn, wallet"`

### Task 8: Launch on a test project, then production

- [ ] **Step 1:** On a test Supabase project: run 033–035, deploy the five functions, set `start_at`, run `wallet-opening.ts --apply`, play a match from two phones, buy an item, check balances.
- [ ] **Step 2:** Send the owner: the dry-run totals from production, and what players will see change (one coin number instead of one per club).
- [ ] **Step 3:** Only after the owner says go: same steps on production, then push `main` (GitHub Pages deploys the app).

**Launch order (added after the final review — strict, same on the test project and production):**

1. SQL Editor: `033-wallet.sql` → `034-catalog-rally.sql` → `035-catalog-office.sql`.
2. Deploy the six functions:
   `supabase functions deploy wallet-settle wallet-claim wallet-buy office-register`
   `supabase functions deploy office-earn office-wallet --no-verify-jwt`
   (the office sends only `x-office-key`, no user JWT; with the gateway's Verify JWT on, those two calls are rejected before the function runs. The functions check the office key themselves and ignore any `apikey` / `Authorization: Bearer <anon key>` the client adds.)
3. Set `wallet_config.start_at`.
4. Run `node scripts/wallet-opening.ts` (dry run → owner's yes) and then `--apply` **immediately**. Its last step sets `wallet_config.opened = true`; the app asks `wallet_is_open()` (start_at set AND opened) and only then uses the wallet. Dry run lists owners whose account no longer exists (or whose ownerId is not a uuid); `--apply` skips them and reports. Matches that end between `start_at` and `--apply` are not paid at that moment (no opening row yet); the next settle / login catch-up pays them (catch-up starts from the opening row's `upTo`).
5. Only then merge / push `main`.

With the `wallet_is_open` gate, merging before the server side is ready is now safe (the app keeps local coins and the local buy path, and makes no settle / claim calls until the wallet is open), but follow the order above anyway.
