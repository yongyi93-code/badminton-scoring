# 销售部上线步骤（Sales department launch）

按顺序做，一步都不要跳。

1. **先合并钱包分支**（wallet）到 main —— 033 / 034 / 035 是它带来的，036 依赖 033 的 `offices` 表。
2. **在 Supabase 后台 SQL Editor 依次跑**：`supabase/033-wallet.sql` → `034-catalog-rally.sql` → `035-catalog-office.sql`。
3. **再跑** `supabase/036-sales.sql`（可以重复跑）。第一次先在测试项目跑一遍，再进正式项目。
4. **部署函数**：
   ```
   supabase functions deploy office-register
   supabase functions deploy sales
   supabase functions deploy sales-office --no-verify-jwt
   supabase functions deploy office-earn --no-verify-jwt
   supabase functions deploy office-wallet --no-verify-jwt
   supabase functions deploy sales-pt --no-verify-jwt
   ```
   `sales-office`、`office-earn`、`office-wallet` 都由组长的办公室电脑调用，只带 `x-office-key`，没有用户登录令牌，所以三个都要关掉网关的 JWT 检查，函数自己用 `x-office-key` 验身份。漏了 `--no-verify-jwt` 的话，网关直接回 401，请求进不到函数。
   `sales-pt` 是 part time 点组长发的临时 link 登录用的：那时他还没登录，也要关掉 JWT 检查，身份靠 link 里的 token。
5. **设 secrets**：
   ```
   supabase secrets set SALES_KEY=<至少 32 个随机字符>
   supabase secrets set VAPID_PUBLIC_KEY=<...> VAPID_PRIVATE_KEY=<...>
   ```
   - `SALES_KEY` 用来加密顾客的名字和号码。**设了之后永远不要换**：换了以前存的资料就再也解不开。没设或短于 32 个字符，`sales` / `sales-office` 每次都回 500。
   - VAPID 和 `notify-social` 用同一套（推送提醒）。
6. **组长连接办公室电脑**：组长打开 RALLY → 「连接我的办公室电脑」，复制只显示一次的钥匙，贴到办公室电脑设定页（`/setup`）的「销售部」那一节，填办公室名字和 Meta 客户表的分页，开启同步。
7. 组长在 RALLY 销售部 · 组长那一屏「换 code」，把加入码发给组员（full time，自己有帐号）；组员用码加入、坐下、点「拿一个」。
   Part time 不用注册：组长在同一屏的「Part time」填名字、选期限、开 link 发给他，点开就进销售部，到期自动停。
