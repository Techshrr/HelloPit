# 开发断点
初始状态：NOT_STARTED。当前只有规范、样稿和素材。下一项 M0-01。历史测试均不继承。
 
每次交接追加记录。

- 时间、执行环境、路径、分支、HEAD 或无 Git
- 任务范围与当前负责人、共享文件锁
- 已实施文件及数据变化
- 已验证命令、退出码、用例号、证据路径
- 未验证依赖、失败复现与风险
- 下一任务、下一条安全命令、恢复顺序


## 2026-12-26 20:59 +08:00 · Wave 0 完成（M0-01 ~ M0-04 / Q001–Q004 PASS）
- 环境：`d:\Project\www.hellopit.com`，Node `v24.22.1`，pnpm `10.7.1`，Docker `29.9.2`，分支 `main`，HEAD `dd65af3`（基线 `98804a8` + 修复 `dd65af3`），无远端。
- 额度：Gemini 主力模型剩余 `88%`（高于 10% 红线，继续推进 Wave 1）。
- 隔离资源：`openforum` compose project；卷 `openforum_pg_data` / `openforum_redis_data` / `openforum_meili_data` / `openforum_uploads` / `openforum_backups`；端口 `127.0.0.1:3000/5434/6381/7702/1027/8027/9102`；既有 `linketic-*`、`openforum-preview-*` 零触碰。
- 依赖兼容性回退：`typescript@6.0.3`（兼容 eslint-config-next/typescript-eslint）、`eslint@9.39.5`（兼容 eslint-plugin-*）。全部精确锁版本无 `^`/`~`/`latest`。
- 已验证命令（均 exit 0）：
  - `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm worker:build`（vitest 11/11 passed）
  - 无 `.env` 模拟 CI `docker compose config --quiet`（default 与全 profiles）
  - `SHA256SUMS` 145/145 匹配
  - standalone 故障探针：停 PG 时 `healthz=200` / `readyz=503` 且 stderr 0 字节无 `uncaughtException`；停 Redis 时 `healthz=200` / `readyz=200` (`redis: degraded`)；恢复后全部 `ok`
  - PG 应用角色 `openforum_app` 执行 `CREATE TABLE` 返回 `permission denied for schema public`
- 下一任务：Wave 1（M1-01 ~ M1-05 / Q005–Q009）并行启动 `db-schema` 与 `contracts-infra`。


## 2026-12-26 21:17 +08:00 · Wave 1 完成（M1-01 ~ M1-05 / Q005–Q009 PASS）
- 额度：Gemini 主力模型剩余 `73%`（高于 10% 红线，继续推进 Wave 2）。
- 交付摘要：
  - `src/contracts/**` + `scripts/verify-contracts.ts`：180 路径 / 210 操作 / 210 唯一 operationId / 16 个 settings 分区，全 `.strict()` Zod，零 `z.any()`。
  - `src/db/schema/**` + `drizzle/0000_init.sql`、`0001_constraints_and_triggers.sql`、`0002_tighten_polymorphic_checks.sql` + `ops/db/roles.sql` + `scripts/db-migrate.ts` + `scripts/db-seed.ts`：85 张逻辑表 / 909 列零偏差，复合/循环延迟外键、CHECK、双分录延迟触发器、floor 不可改、单帖标签 ≤3、10 张不可变表禁 UPDATE/DELETE、双 Seed 幂等零假用户假帖。
  - `src/lib/crypto.ts`、`src/lib/password-blacklist.ts`、`src/lib/rate-limit.ts`、`src/worker/**`、`src/modules/site/**`：AES-256-GCM 轮换、scrypt N=131072 并发信号量、Redis->PG 限流降级、Outbox 25 批 SKIP LOCKED 租约恢复与去重、配置草稿/发布/回退乐观锁及深层密钥剥离。
- 主控归并修复：更新 `package.json`（`db:migrate`/`db:seed`/`verify:contracts`/`worker:start`）与 `Dockerfile` worker 入口路径，并在 `ops/db/init-roles.sql` 补 `CREATE EXTENSION IF NOT EXISTS pg_trgm;`。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint`、`test` (27/27)、`test:integration` (16/16)、`build`、`worker:build`、真实停 Redis 51ms 降级 PG 实测。
- 下一任务：Wave 2（M2-01 ~ M2-05 / Q010–Q014）并行启动 `ui-design`、`mail-legal-install`、`auth-base`。


## 2026-12-26 21:31 +08:00 · Wave 2 完成（M2-01 ~ M2-05 / Q010–Q014 PASS）
- 额度：Gemini 主力模型剩余 `46%`（高于 10% 红线，接下来精简为每波次 2 名实现 worker 推进 Wave 3）。
- 交付摘要：
  - M2-01/02：Tailwind v4 + `design/tokens.css` + Emil 动效规范 + `x-nonce` 防白屏脚本 + 完整基础组件库 + `SiteBrand`（40 字长名/无图标/深色回退/`/api/uploads/{id}`）+ `RoleTag`（楼主/版主双身份）+ `ForumShell`/`DetailShell`/`AdminShell` + 手机抽屉全入口（含 `/check-in`）+ `AppearanceModal` + `HoverUserCard` + `PluginSlot` + `/site.webmanifest` + `/credits` + `/maintenance` + `not-found`/`error`。
  - M2-03：41 邮件模板封闭枚举与单遍防注入双格式渲染、SSRF（含展开形态 IPv6/IPv4-mapped/NAT64）阻断、Mailpit 实投、1/5/30/120m 退避、`unknown`/用后清密文、发送前重查偏好抑制、HMAC 退订。
  - M2-04：7 对中英文法律模板变量核验与缺主体阻断公开、`pnpm site:claim`（终端无明文令牌）、PG 单例咨询锁 `/api/install/{enroll,claim}` 原子建唯一 owner + MFA + 10 恢复码与重放拒绝、`/install` 向导。
  - M2-05：生产 `__Host-of_session`、7d/30d 与管理 20m/8h 会话引擎、`auth_epoch` 全端即时失效、TOTP 原子防重放 + 5 次限频、10 恢复码单次并发消费撤旧会话、统一 `authorize`（楼主派生、版主任期实时校验、保护最后 owner、利益冲突回避 `403 RECUSAL_REQUIRED`）。
- 主控归并修复：`package.json` `test:integration` 增加 `--no-file-parallelism` 消除共享 PG 集成测试竞态；对齐 `EnrollmentSchema` 的可选 `qrCodeDataUrl`。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint`、`test` (76/76)、`test:integration` 串行 (24/24)、`build`、`worker:build`、IPv6 SSRF 向量 0 绕过、PG 零残留。
- 下一任务：Wave 3（M3-01 ~ M3-08 / Q015–Q022），精简 2 worker 并行推进：`auth-core`（M3-01~03, M3-07）与 `auth-oauth-account`（M3-04~06, M3-08）。


## 2026-12-26 21:41 +08:00 · 规范暂停断点（触发 5 小时额度 10% 保护线）
- **暂停原因**：Gemini 5 小时额度降至 **`10%`**（重置时间 `2026-12-26T17:29:14Z` / 北京时间 `2026-12-27 01:29`）；同时 `verifier`（原切至第三方 `claude-opus-5-5-high`）报 `RESOURCE_EXHAUSTED (429): 5-hour third-party usage limit reached`。严格遵守“5 小时额度剩 10% 规范暂停”指令，停止派发新任务与耗时构建/测试。
- **环境与 Git 断点**：
  - 工作目录：`d:\Project\www.hellopit.com`
  - 分支 / HEAD：`main` / `9ec104a`（已提交 Wave 0–2 全部通过独立验收的代码）
  - 已完成且已独立验收（14/77 工作包）：
    - Wave 0：`M0-01 ~ M0-04`（`Q001–Q004 PASS`，commit `98804a8` + `dd65af3`）
    - Wave 1：`M1-01 ~ M1-05`（`Q005–Q009 PASS`，commit `4954281`）
    - Wave 2：`M2-01 ~ M2-05`（`Q010–Q014 PASS`，commit `9ec104a`）
  - 隔离 Docker 服务：`openforum-postgres` (5434)、`openforum-redis` (6381)、`openforum-meilisearch` (7702)、`openforum-mailpit` (1027/8027) 运行中（未触碰 `linketic-*`、`openforum-preview-*`）。
- **未提交工作树（Wave 3 实现已完成、待恢复后独立复核，共 32 个未跟踪条目，`TASKS.md` 保持 `[ ]` 未勾选）**：
  - `auth-core`（#37，M3-01/02/03/07）：`src/modules/invites/`、`src/modules/identity/{http-helpers,pending,registration,local-auth,password-email}.ts`、`src/app/api/auth/{context,me,register,verify-email,login,logout,reauth,challenge,complete-signup,pending,password,email}/`、`src/app/api/invites/`、`src/app/{login,register,verify-email,complete-signup,forgot-password,reset-password,waitlist,auth/challenge,invite,settings/security/confirm}/`、`tests/{unit,integration}/m3-auth-core.test.ts`
    - 作者自测记录：`pnpm typecheck && pnpm lint && pnpm vitest run --no-file-parallelism tests/unit/m3-auth-core.test.ts tests/integration/m3-auth-core.test.ts` exit 0（16/16 passed，PG 零残留）。
  - `auth-oauth-account`（#36，M3-04/05/06/08）：`src/modules/identity/{oauth-common,google,github,onetap,account-security}.ts`、`src/modules/account/`、`src/app/api/auth/{oauth,google,link,identities,mfa}/`、`src/app/api/account/`、`src/app/api/users/`、`src/ui/auth/`、`src/app/{auth/link,u,settings}/`（未改 `settings/security/confirm`）、`tests/{unit,integration}/m3-oauth-account.test.ts`
    - 作者自测记录：`pnpm typecheck` exit 0、独占文件 `eslint` exit 0、`vitest` 12/12 passed（PG 零残留）。
- **待处理备注（恢复后合并时决定）**：
  - `src/contracts/auth.ts` `ContextSchema.registrationMode` 与 `src/contracts/settings.ts` `RegistrationSectionSchema.mode` 目前为 `open | invite_only | closed`；`auth-core` 内部已支持 `hybrid`，`/api/auth/context` 暂将 `hybrid` 映射为 `invite_only`。恢复时需统一确认是否扩展契约枚举为 `open | hybrid | invite_only | closed`。
- **未验证部分**：
  - Wave 3（M3-01 ~ M3-08 / Q015–Q022）**尚未经 `verifier` 独立复核，尚未跑 `pnpm build` / `pnpm worker:build` 及提交 commit**。
  - Wave 4–8（M4-01 ~ M8-05，共 55 个工作包）尚未开始。
- **无损恢复指令与下一步命令**：
  1. 额度重置后读取 `AGENTS.md`、`STATUS.md`、`TASKS.md`，核对 `git status`（确认上述 32 个未跟踪路径完好）。
  2. 将 `verifier` 切回有额度的模型（如 `gemini-4-neon-xhigh`），运行：
     `pnpm verify:contracts && pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration && pnpm build && pnpm worker:build`
  3. `verifier` 独立验收 Q015–Q022 通过后，主控更新 `TASKS.md` / `qa/cases.csv` / `STATUS.md` 并 `git commit` Wave 3，再按 M4 → M5 → M6 → M7 → M8 继续推进。


## 2026-12-26 22:09 +08:00 · Wave 3 完成（M3-01 ~ M3-08 / Q015–Q022 PASS）
- 额度：Gemini 主力模型剩余 **`32%`**（重置时间 `2026-12-26T18:47:13Z`，高于 10% 红线，继续推进 Wave 4A）。
- 主控补齐：`src/contracts/{settings,auth}.ts`、`src/modules/site/policy.ts`、`src/app/api/auth/context/route.ts` 补齐 `"hybrid"` 枚举与透传。
- 闭环缺陷（均经 verifier 复验通过）：全站 CSRF subject 统一 `s:${sessionId}` / `b:${browserHash}`、GitHub 老号 `bypass_evidence` 对齐 `{rule:"github_veteran",passed}`、OAuth/One Tap MFA 统一 `mfa_login` + `of_mfa` Cookie、OAuth `intent="reauth"` 消费 `reauth_proof` / `of_reauth` 提权、第三方补邮链路继承 `provider/subject/bypass_evidence` 防撞邮合并、`security_changed` 邮件模板变量与 Savepoint 事务保护、`GoogleOneTap` 复用父组件 `csrfToken` 消除并发覆写 Cookie 竞态。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint`、`test` (93/93)、`test:integration` (37/37)、`build`、`worker:build`、PG 19 表零残留。
- 下一任务：Wave 4A（M4-01 ~ M4-09 / Q023–Q031），并行 `forum-core` 与 `forum-ui-engage`。


## 2026-12-26 22:19 +08:00 · 规范暂停断点（触发 5 小时额度 9% 保护线）
- **暂停原因**：Gemini 5 小时额度降至 **`9%`**（低于 10% 红线，重置时间 `2026-12-26T18:47:13Z` / 北京时间 `2026-12-27 02:47`）；且 `monitor`、`verifier` 被外部环境切至第三方 Claude 模型后报 `RESOURCE_EXHAUSTED (429): Third-party quota reached`。严格遵守“5 小时额度剩 10% 规范暂停”指令，停止派发新任务与耗时构建/测试。
- **环境与 Git 断点**：
  - 工作目录：`d:\Project\www.hellopit.com`
  - 分支 / HEAD：`main` / `bf01b86`（已提交 Wave 0–3 全部通过独立验收的代码）
  - 已完成且已独立验收提交（22 / 77 工作包）：
    - Wave 0：`M0-01 ~ M0-04`（`Q001–Q004 PASS`，`98804a8` + `dd65af3`）
    - Wave 1：`M1-01 ~ M1-05`（`Q005–Q009 PASS`，`4954281`）
    - Wave 2：`M2-01 ~ M2-05`（`Q010–Q014 PASS`，`9ec104a`）
    - Wave 3：`M3-01 ~ M3-08`（`Q015–Q022 PASS`，`bf01b86`）
  - 隔离 Docker 服务：`openforum-postgres` (5434)、`openforum-redis` (6381)、`openforum-meilisearch` (7702)、`openforum-mailpit` (1027/8027) 运行中（未触碰 `linketic-*`、`openforum-preview-*`）。
- **未提交工作树（Wave 4A 进行中/待复核，共 35 条变更，`TASKS.md` 中 M4 保持 `[ ]`）**：
  - `forum-core`（#56，M4-02~06 已实现并自测通过）：`src/modules/community/`、`src/modules/media/`、`src/app/api/{categories,tags,topics,comments,drafts,preview,uploads}/`、`tests/{unit,integration}/m4-forum-core.test.ts`
    - 作者自测：`vitest` 2 files / 13 tests passed（含 100 并发回复无重号、撤回 #30、#31 居第 2 页、待审通过取 #101）、PG 测试数据已清理。
    - 待修小项：`LocalStorageAdapter.put` 未使用参数 `_contentType`（1 lint warning）。
  - `forum-ui-engage`（#58，M4-01, M4-07~09 已全部完成并自测通过）：`src/app/page.tsx`、`src/modules/{community-read,wallet,notifications}/`、`src/app/api/{reactions,bookmarks,awards,account/{bookmarks,following,blocks,posts},notifications}/`、`src/app/{c,tag,t,new,drafts,notifications,bookmarks,following,me}/`、`src/ui/{editor,forum}/`、`tests/{unit,integration}/m4-engage.test.ts`
    - 作者自测：`pnpm typecheck && pnpm lint && pnpm vitest run --no-file-parallelism tests/unit/m4-engage.test.ts tests/integration/m4-engage.test.ts` exit 0（`tsc --noEmit` 0 error、`eslint .` 0 error、unit 7/7 + integration 5/5 passed，`afterAll` 已清理 PG 数据）。
- **未验证 / 未开始**：
  - Wave 4A（M4-01 ~ M4-09 / Q023–Q031）尚未完成 `forum-ui-engage` 收尾、`verifier` 独立验收、全量 `build`/`worker:build` 及提交 commit。
  - Wave 4B–8（M4-10 ~ M8-05，共 46 个工作包）尚未开始。
- **无损恢复指令与下一步命令**：
  1. 额度重置后读取 `AGENTS.md`、`STATUS.md`、`TASKS.md`，核对 `git status` 并检查 `monitor`、`verifier` 模型（确保均使用 Gemini 模型）。
  2. 先收尾 `forum-ui-engage` 剩余 `Field` TS 错误与自身测试，再检查 PG 是否有 `m4` 测试残留。
  3. 运行全量校验：`pnpm verify:contracts && pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration && pnpm build && pnpm worker:build`
  4. 由 `verifier` 独立验收 Q023–Q031 通过后提交 Wave 4A commit，继续推进 Wave 4B → Wave 8。


## 2026-12-26 22:34 +08:00 · Wave 4A 完成（M4-01 ~ M4-09 / Q023–Q031 PASS）
- 额度：Gemini 主力模型剩余 **`82%`**（重置时间 `2026-12-26T19:25:10Z`，高于 10% 红线，继续推进 Wave 4B）。
- 交付摘要：纯 RSC SSR 35/1 分页与热门/置顶榜单、Markdown-it + Shiki 受控 `tok-*` class + 去重 TOC + `/jump/{ref}` 外链回填（含待审评论放行回填）、Local/S3 私有存储与 Sharp 去 EXIF 重编码及孤儿清理、隔离草稿 409 `serverContent` 双版本比对与发布精确清理、30min 自改/超时复审、100 并发原子楼号（#30 留占位、#31 稳居第 2 页、待审通过取号）、采纳信誉联动 `+5/-5`、前置摘要排除口令活动且无重复 floor id、楼层引用闭环、双分录积分打赏防死锁防透支、通知去重/游标标读/实时复核隐藏去摘要。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`test` (109/109)、`test:integration` (46/46)、`build`、`worker:build`、PG 20 表与 `data/uploads` 零残留。
- 下一任务：Wave 4B（M4-10 ~ M4-18 / Q055–Q059, Q070–Q073），并行 `growth-suite` 与 `roles-giveaways-entry`。


## 2026-12-26 22:58 +08:00 · Wave 4B 完成（M4-10 ~ M4-18 / Q055–Q059, Q070–Q073, X001–X014, R001–R021 PASS）
- 交付摘要：
  - `growth-suite`（M4-10~13）：Lv.1–10 阈值与满级防除零、`xp_entries` 不可变与反向行冲正、40 XP 自然贡献日上限截断与冲正、PG 时钟+IANA 时区签到（50 并发防重、闰日跨月连签、7/30 日奖励、月配额 1 次近 7 日补签不补奖）、6 默认任务并发领奖防重与 `badge_sources` 多来源撤回保护、4 榜单 `1/1/3` 竞赛排名与读取端实时排除退出/隐藏/封禁/注销用户、`MemberGrowthCard` 导出组件。
  - `roles-giveaways-entry`（M4-14~18）：实时 OP/本区版主与回避、`GET /api/topics/[id]/actions`、追加说明日限 3 次/1000 字、楼主推荐 1 条、管理申请唯一与撤回、4 种参加方式（`button`/`comment`/`phrase`/`keyword`）发起表单与 Markdown AST 自然文本提取规范化、实物奖品开关/官方校验、纯口令豁免与隔离、评论同步报名钩子（`comment-entry-hook.ts`）、20 并发回复 1 票、待审意图撤回与截止后编辑防改池。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`test` (124/124)、`test:integration` (58/58)、`build`、`worker:build`、PG 23 表零残留。
- 归并接线待办（恢复后第一步完成，仅 3 处轻量挂载）：
  1. `MemberGrowthCard` → 首页右侧 `src/app/page.tsx`
  2. `TopicAuthorToolbar` & `GiveawayEntryCard` → 主题详情页 `src/app/t/[id]/page.tsx`
  3. `prepareCommentGiveawayEntry` / `finalizeCommentGiveawayEntry` / `settlePendingCommentEntryOnPublish` / `onCommentEditedForGiveaway` → `src/modules/community/comments.ts` 及 `/api/topics/[id]/comments`
- 实时额度：Gemini 5 小时额度剩余 **`12%`**（逼近 10% 保护线，重置时间 `2026-12-26T19:25:10Z` / 北京时间 `2026-12-27 03:25`）。不足以安全启动下一波次（Wave 5A），现主动在干净基线 `d980261` 处规范暂停。
- **当前无损断点**：
  - 工作目录：`d:\Project\www.hellopit.com` · 分支：`main` · HEAD：`d980261`（工作树 clean，无远端）
  - 已完成且已独立验收提交：**40 / 77 工作包**（M0–M4 全量通过！）
    - Wave 0：`M0-01 ~ M0-04`（`Q001–Q004 PASS`，`98804a8` + `dd65af3`）
    - Wave 1：`M1-01 ~ M1-05`（`Q005–Q009 PASS`，`4954281`）
    - Wave 2：`M2-01 ~ M2-05`（`Q010–Q014 PASS`，`9ec104a`）
    - Wave 3：`M3-01 ~ M3-08`（`Q015–Q022 PASS`，`bf01b86`）
    - Wave 4A：`M4-01 ~ M4-09`（`Q023–Q031 PASS`，`9adf5b8`）
    - Wave 4B：`M4-10 ~ M4-18`（`Q055–Q059, Q070–Q073, X001–X014, R001–R021 PASS`，`d980261`）
  - 隔离 Docker 服务：`openforum-postgres` (5434)、`openforum-redis` (6381)、`openforum-meilisearch` (7702)、`openforum-mailpit` (1027/8027) 全部 `healthy`；PG 业务表零残留（仅保留种子）。
  - 待开始：**37 / 77 工作包**（M5–M8：治理/版主/开奖/后台、搜索/SEO/GEO/法律隐私/外链页、备份恢复/受控升级、三引擎 Playwright E2E 与终审）。
- **下次恢复第一步**：
  1. 确认 Gemini 额度已重置且 `monitor`/`verifier` 使用 Gemini 模型。
  2. 先由主控或首个 worker 完成上述 3 处 Wave 4B 轻量接线（`MemberGrowthCard` → 首页、`TopicAuthorToolbar`/`GiveawayEntryCard` → `/t/[id]`、`comment-entry-hook` → `comments.ts`）。
  3. 启动 Wave 5A（`moderation-roles`：M5-02~05, M5-15~16 + `giveaway-ops-draw`：M5-11~14, M5-17），随后 Wave 5B（`admin-console`：M5-01, M5-06~10）→ Wave 6 → Wave 7 → Wave 8。


## 2026-12-28 12:49 +08:00 · Wave 4B 接线 + Wave 5A 完成（M5-02~05, M5-11~17 / Q033–Q036, Q061–Q064, Q074–Q076, X016–X026, R022–R032 PASS）
- 额度：Gemini 主力模型剩余 **`27%`**（重置时间 `2026-12-28T08:01:36Z`，高于 10% 红线，继续推进 Wave 5B）。
- 主控接线：`src/app/page.tsx`（`MemberGrowthCard`）、`src/modules/community/comments.ts`（`comment-entry-hook.ts` 全链路）、`src/app/t/[id]/page.tsx`（`topicUpdates`、`TopicAuthorToolbar`、`GiveawayEntryCard`）。
- Wave 5A 交付摘要：
  - `moderation-roles`：沙盒双条件退出与限频、Turnstile Siteverify 与无键击遥测、四维评分 v1（`0.4B+0.3T+0.2D+0.1A`）+ SimHash64 + 纯口令豁免、三人折叠与 15m 案件租约、14 日申诉改判逆操作、30 日邀请复核禁连坐、版主任期/二步/撤权到期即时失效、强制回避 `403 RECUSAL_REQUIRED`、禁处罚其他在任管理人员、分区禁言近期二步、待审回复审核通过结算抽奖意图、`/ruling`/`/appeals`/`/mod`/`/settings/moderation`。
  - `giveaway-ops-draw`：数字码 AES-256-GCM 独立 HKDF AAD 加密入库、活动审核强制近期二步与主办自审 `RECUSAL_REQUIRED`、截止不可变快照 `cutoff_at=closes_at`、`crypto.randomInt` Fisher-Yates 无偏开奖（并发单提交/流标/余量返还/禁重排）、领奖近期二步/到期竞争候补胜出/最多 2 轮 7 日递补共用游标、数字码零明文查看、实物地址加密与结案无争议 30 日清理、对齐 M2 邮件偏好与 `award_reminder` 加密队列、`/me/giveaways/[id]/claim`。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`test` (136/136)、`test:integration` (69/69)、`build`、`worker:build`、PG 25 表彻底零残留且 `settings.features.physicalPrizes=false` 已还原。
- 下一任务：Wave 5B（M5-01, M5-06~10 / Q032, Q037–Q040, Q060, X015）管理后台全量 API 与页面。


## 2026-12-28 13:00 +08:00 · 规范暂停断点（Gemini 额度 13% 逼近 10% 红线）
- **暂停原因**：Gemini 5 小时额度降至 **`13%`**（重置时间 `2026-12-28T08:01:36Z` / 北京时间 `16:01`），且 `verifier`（原误切至第三方 `claude-opus-5-5-high`）报 `RESOURCE_EXHAUSTED (429)`；`admin-core-api` 亦处于 `waiting` 停下状态。为严守 10% 保护线，立即保存完整断点并暂停，不执行耗时全量验收。
- **环境与 Git 断点**：
  - 工作目录：`d:\Project\www.hellopit.com` · 分支：`main` · HEAD：`e4b7e0a`（无远端）
  - 已完成且已独立验收提交：**51 / 77 工作包**（M0–M4 全部 + Wave 5A 全部）
  - 隔离 Docker 服务：`openforum-postgres` (5434)、`openforum-redis` (6381)、`openforum-meilisearch` (7702)、`openforum-mailpit` (1027/8027) 全部 `healthy`。
- **未提交工作树（Wave 5B 已落盘待收尾与独立验收，共 20 个未跟踪条目，`TASKS.md` 中 M5-01, M5-06~10 保持 `[ ]`）**：
  - `admin-ui-pages`（#95，已完成并自测）：`src/app/admin/**`（25 个后台路由 + `layout.tsx`/`_guard.tsx`）、`src/ui/admin/**`（23 导航项零死链、20 个业务视图）；作者自测 `pnpm typecheck` 与 scoped `eslint` 均 exit 0。
  - `admin-core-api`（已落盘，**尚未在 board 发 `[done]` 汇报自测结果**）：`src/modules/admin/`、`src/app/api/admin/{overview,users,categories,tags,badges,announcements,invites,settings,integrations,mail,growth,tasks,rankings,audit,jobs}/`、`tests/{unit,integration}/m5-admin.test.ts`。
- **无损恢复指令与下一步命令**：
  1. 额度重置后读取 `AGENTS.md`、`STATUS.md`、`TASKS.md`，确保 `monitor` 与 `verifier` 使用 Gemini 模型（`gemini-helium-high` / `gemini-4-neon-xhigh`）。
  2. 先核查 `admin-core-api` 测试与实现完整度，再运行：
     `pnpm verify:contracts && pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration && pnpm build && pnpm worker:build`
  3. 由 `verifier` 独立验收 Wave 5B（Q032, Q037–Q040, Q060, X015），确认 PG 零残留后更新 `TASKS.md` / `qa/*.csv` / `STATUS.md` 并 `git commit` Wave 5B。
  4. 随后依次推进：Wave 6（M6 检索/SEO/GEO/法律隐私/外链 `/jump`）→ Wave 7（M7 备份恢复/受控升级）→ Wave 8（M8 三引擎 Playwright E2E + 最终独立复核）。


## 2026-12-28 13:21 +08:00 · Wave 5B 完成（M5-01, M5-06~10 / Q032, Q037–Q040, Q060, X015 PASS）
- 累计完成并独立验收提交：**57 / 77 工作包（M0–M5 全量完成）**。
- 额度：Gemini 主力模型剩余 **`38%`**（重置时间 `2026-12-28T10:02:56Z`，高于 10% 红线，继续推进 Wave 6）。
- 交付摘要：35 条 `/api/admin/**` Route Handlers + `src/modules/admin/`（11 文件）+ 25 个 `/admin/**` 页面 + 20 个业务视图（23 导航项零死链，统一 `AdminShell` 与版主实时任期守卫）。闭环修复：设置 `publishedVersion` 贯通草稿→发布→回退、成长阈值发布/回退同事务重算线上 `growth_accounts.level`、排行榜单榜开关在前台生效、`ModerationView` 批量审核 `resourceId` 与 `/t/` 链接修正、全量前后端字段对齐及 `datetime-local` 时区修复。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`test` (142/142)、`test:integration` (75/75)、`build`、`worker:build`、PG 25 表零残留且种子完整。
- 下一任务：Wave 6（M6-01 ~ M6-10 / Q041–Q046, Q065–Q067, Q077, X027–X036, R033–R035），并行 `search-seo-geo` 与 `privacy-outbound`。


## 2026-12-28 13:35 +08:00 · 规范暂停断点（触发 5 小时额度 5%–7% 保护线）
- **暂停原因**：Gemini 5 小时额度降至 **`7%`**（`swarm{action:"models"}` 实时查询，随后系统告警提示 `gemini-helium-high` 仅剩 **`5%`**，均已跌破 10% 红线，重置时间 `2026-12-28T10:02:56Z` / 北京时间 `18:02:56`）；同时系统自动切至第三方 Claude 模型的 `verifier`（`claude-opus-5-5-high`）与 `monitor`（`claude-sonnet-5-5-low`）均报 `RESOURCE_EXHAUSTED (429): Third-party quota reached`。当前全部实现 worker（`search-seo-geo`、`privacy-outbound`）均已 `waiting` 静默（0 token 消耗）。
- **环境与 Git 断点**：
  - 工作目录：`d:\Project\www.hellopit.com` · 分支：`main` · HEAD：`51c7104`（无远端）
  - 已完成且独立验收提交：**57 / 77 工作包**（M0–M5 全量）
  - 隔离 Docker 服务：`openforum-postgres` (5434)、`openforum-redis` (6381)、`openforum-meilisearch` (7702)、`openforum-mailpit` (1027/8027) 运行中，零触碰外部项目。
- **未提交工作树（Wave 6 共 40 个未跟踪条目，无越界修改共享文件，`TASKS.md` 中 M6 保持 `[ ]`）**：
  - `search-seo-geo`（#111，M6-01~03 / Q041–Q043）：`src/modules/{search,seo}/`、`src/cli/reindex.ts`、`src/app/api/{search,topics/[id]/md,og}/`、`src/app/{search,sitemap.xml,robots.txt,llms.txt,feed.xml}/`、`tests/{unit,integration}/m6-search-seo.test.ts`；作者自测 `eslint` 0 error/0 warning、`vitest` 21/21 passed、`pnpm reindex --dry-run` exit 0、PG 与 Meili 零残留。
  - `privacy-outbound`（#113，M6-04~10 / Q044–Q046, Q065–Q067, Q077, X027–X036, R033–R035）：`src/modules/{outbound,privacy}/`、`src/cli/replay-deletions.ts`、`src/app/(exit)/`、`src/app/api/{legal,preferences,mail,account/{export,delete,cancel-delete,jobs},outbound,admin/{legal,privacy,links,outbound}}/`、`src/app/{legal,about,settings/privacy/confirm,admin/{legal,privacy,links}}/`、`src/ui/{legal,outbound,privacy}/`、`tests/{unit,integration}/m6-privacy-outbound.test.ts`；作者自测全仓 `pnpm typecheck` 0 error、`pnpm lint` 0 error（仅 `(exit)/layout.tsx` 裸 `<img>` 1 warning）、`vitest` 15/15 passed（含 `qa/outbound-cases.json` 16/16、X027–X036、R033–R035、`openforum_app` 追加 `erasure_receipts`）、`pnpm replay-deletions --dry-run` exit 0。
- **恢复后主控归并待办**：
  1. 补挂 `src/ui/admin/nav.ts` 的 `/admin/legal`、`/admin/privacy`、`/admin/links` 导航入口；
  2. 核查 `/jump` 与 `/jump/[ref]` SSR 响应复用 `OUTBOUND_SECURITY_HEADERS`（`src/proxy.ts` / `next.config.ts`）及处理 `(exit)/layout.tsx` 1 条 lint warning 以保持 0 warning；
  3. 确认 `verifier` 切回 `gemini-4-neon-xhigh`、`monitor` 切回 `gemini-helium-high`（绝不用 `claude-*`）；
  4. 由 `verifier` 运行 Wave 6 全量门禁（`pnpm verify:contracts && pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration && pnpm build && pnpm worker:build`、隐藏主题零泄漏、真实 200 `Vary: Accept`、`outbound-cases.json` 16/16、X027–X036、R033–R035、PG 零残留）；
  5. 通过后 `kill` Wave 6 两名 worker，更新 `TASKS.md` / `qa/*.csv` / `STATUS.md` 并提交 Wave 6 commit，再推进 Wave 7（M7-01~05）→ Wave 8（M8-01~05）。
- **未开始**：Wave 7（5 项）+ Wave 8（5 项）共 10 个工作包。


## 2026-12-28 16:37 +08:00 · Wave 6 完成（M6-01~10 / Q041–Q046, Q065–Q067, Q077, X027–X036, R033–R035 PASS）
- 累计完成并独立验收提交：**67 / 77 工作包（M0–M6 全量完成！）**。
- 新红线落地：永久禁用 Claude 模型；周额度低于 `4%` 或 5 小时额度低于 `10%` 立即保存断点并规范暂停。
- 额度：Gemini 周额度剩余 **`10%`**（重置时间 `2026-12-30T15:58:14Z`，高于 `4%` 周额度暂停红线，继续推进 Wave 7）。
- 主控归并接线：`src/ui/admin/{nav.ts,AdminLayoutShell.tsx}` 补挂 `/admin/{links,legal,privacy}`、`src/app/(exit)/layout.tsx` 接入动态站标并清零 warning、`src/proxy.ts` 为 `/jump` 页面统一下发严格安全头 + `x-nonce`、`src/app/t/[id]/page.tsx` 接通 canonical/`only_op` noindex/1200×630 OG。
- 独立验收结果（均 exit 0）：`verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`test` (19 files / 167 tests，含 `qa/outbound-cases.json` 16/16)、`test:integration` (15 files / 86 tests，含 X027–X036, R033–R035)、`build`、`worker:build`、隐藏主题全链路零泄漏、真实 200 `Vary: Accept`、PG 与 Meili 零残留且种子完整（已顺手清理 `outbox#3066`）。
- 下一任务：Wave 7（M7-01 ~ M7-05 / Q047–Q050, Q068, X037），单 worker 精炼推进 `ops-backup-updater`。


## 2026-12-28 16:55 +08:00 · Wave 7 完成（M7-01 ~ M7-05 / Q047–Q050, Q068, X037 PASS）
- 累计完成并独立验收提交：**72 / 77 工作包（M0–M7 全量完成！）**。
- 额度：Gemini 周额度剩余 **`6%`**（重置时间 `2026-12-30T15:58:14Z`，距 `4%` 红线仅剩 `2%`，谨慎推进 Wave 8 极简验收或随时规范暂停）。
- 交付摘要：`ops/backup/{backup.ts,backup.sh}` + `ops/restore/{restore.ts,restore.sh}`（支持 `pg_dump` 与跨平台 `logical_pg`、可选 AES-256-GCM、SHA-256 清单、`jsonb` 数组/对象还原、防覆盖 `openforum.public` 护栏、RPO/RTO 报告）、`updater/{hmac,manifest,state-machine,server}.ts`（HMAC-SHA256 60s/180s + 离线 Ed25519 + 无通用命令/Docker socket + 磁盘+30% + 连续 3 次健康探测失败自动回退/维护态 503 + SSE `Last-Event-ID`）、`src/modules/releases/**`、`/api/admin/upgrade/**`、`/admin/upgrade`（`UpgradeView.tsx`）、`src/cli/reconcile.ts`（双分录/XP/签到/抽奖对账 + 发奖前快照恢复自动冻结 `features.giveaways=false`）、`ops/runbooks/`（5 份简体中文运维手册）。
- 主控归并：`src/ui/admin/{nav.ts,AdminLayoutShell.tsx}` 补挂 `/admin/upgrade`（`owner` 可见）；`package.json` 已包含 `reconcile` 脚本。
- 独立验收闭环（均 exit 0）：修复 5 处 P1 + 2 处真实状态机/排序 bug 后复跑 `verify:contracts`、`typecheck`、`lint` (0 error / 0 warning)、`m7-ops-updater` (2 files / 7 passed)、`reconcile --no-freeze` (`ok: true`)、`build`、`worker:build`、PG 零残留。
- 下一任务：Wave 8（M8-01 ~ M8-05 / Q051–Q054, Q069, X038）— 浏览器 E2E、视觉截图复核与最终独立交付审计。


## 2026-12-28 17:01 +08:00 · M8-01 完成 & QA 证据回填（73 / 77 工作包 PASS）
- 回填进度：`qa/cases.csv`（Q041–Q051, Q065–Q068, Q077 → `PASS`）、`qa/extended.csv`（X027–X037 → `PASS`）、`qa/roles-draw.csv`（R033–R035 → `PASS`）、`qa/provider-matrix.csv`（严格区分本地实测 `PASS` 与 `PENDING_REAL_CREDENTIALS` / `PENDING_OPERATOR_SIGN_OFF`）。
- M8-01（Q051）全量回归链全部 exit 0：
  - `pnpm verify:contracts`：PASS（180 paths / 210 operations / 210 unique operationIds, 16 settings sections, 0 conflicts, 0 `z.any()`）
  - `pnpm typecheck` & `pnpm lint`：0 error / 0 warning
  - `pnpm test`：**20 files / 171 tests passed**
  - `pnpm test:integration`：**16 files / 89 tests passed**（`--no-file-parallelism`）
  - `pnpm build` & `pnpm worker:build`：PASS（Next.js 16.5.3 Turbopack + Worker TS）
- PG 残留核验：`users/topics/comments/releases/audit/link_totals` 全 `0`（已顺手清理 `m6-privacy-outbound` 残留的 1 条 `link.reported` outbox 行）。
- 额度：Gemini 周额度剩余 **`6%`**（重置时间 `2026-12-30T15:58:14Z`，距 **4%** 红线仅剩 2%；Claude 模型永久禁用）。
- 剩余 4 项：`M8-02`（三引擎 Playwright 浏览器与设计回归 Q052）、`M8-05`（新增模块 E2E + X038 / Q069）、`M8-03`（外部真实凭据联调 Q053）、`M8-04`（最终发布评审与移交 Q054）。
- 备注：本地 Playwright `1.66.1` 及 Chromium/Firefox/WebKit 均已安装就绪。


## 2026-12-28 17:03 +08:00 · 规范暂停断点（周额度剩余 5%，逼近 4% 保护红线）
- **暂停原因**：Gemini 周额度已降至 **`5%`**（重置时间 `2026-12-30T15:58:14Z` / 北京时间 `2026-12-30 23:58:14`），距“周额度低于 4% 规范暂停”红线仅剩 1%，不足以安全完成 Wave 8 三引擎 Playwright 浏览器 E2E、真实截图视觉复核与 10 项全项目终审。Claude 模型全程未启用。
- **当前干净基线**：目录 `d:\Project\www.hellopit.com` · 分支 `main` · HEAD 见本次提交（无远端，工作树 clean）· 隔离 Docker 4 容器 healthy，PG 业务表与 Meilisearch 零残留。
- **已完成且已独立验收提交（73 / 77 工作包）**：
  - M0–M7 全量（72/77）+ M8-01 全栈连续构建与全量回归（20 单元 / 171 用例 + 16 集成 / 89 用例 + `verify:contracts` 180 路径/210 操作 + `typecheck`/`lint` 0/0 + `build` + `worker:build`）。
  - `qa/cases.csv`、`qa/extended.csv`、`qa/roles-draw.csv` 已回填至 M7 + M8-01；`qa/provider-matrix.csv` 已严格区分本地实测 `PASS` 与 `PENDING_REAL_CREDENTIALS` / `PENDING_OPERATOR_SIGN_OFF`。
- **剩余 4 项（全部在 Wave 8）**：
  1. `M8-02`（Q052）：Playwright 三引擎（Chromium/Firefox/WebKit，本地 `1.66.1` 已预装）× 5 视口（320/390/768/1024/1440）、明暗模式、键盘可达、长文、弱网、零控制台/网络错误、改名「山野同行」+ 40 字无图标全触点检查及截图存入 `artifacts/<date>/` 并逐张 `read_file` 视觉复核。
  2. `M8-05`（Q069 / X038）：新增模块 E2E 回归，含键盘与 320px 下长域名 `/jump`、签到月历、领奖页无整页横滚验证。
  3. `M8-03`（Q053）：如用户提供真实 Google/GitHub/One Tap/SMTP/Turnstile/S3-R2/镜像仓库凭据则执行实测，否则按规范保持 `PENDING_REAL_CREDENTIALS` 分列报告（绝不以模拟冒充真联调）。
  4. `M8-04`（Q054）：独立 10 项全项目终审（对照 `legacy-map.csv` 66 条、77 工作包、85 表、210 API、41 邮件、24 界面场景）与最终移交报告。
- **无损恢复第一步**：周额度重置后回复“继续执行”，直接派发 `e2e-runner`（`gemini-helium-high`）编写 `playwright.config.ts` 与 `tests/e2e/**` 执行 M8-02 + M8-05，再由 `verifier`（`gemini-4-neon-xhigh`）逐图审阅并完成 M8-04 终审交付。


## 2026-12-28 17:49 +08:00 · Wave 8 收官完成（76 / 77 本地可验工作包全部 PASS；M8-03 外部真实联调诚实分列）
- **最终状态**：`M0–M7` 全量 + `M8-01`、`M8-02`、`M8-04`、`M8-05` 全部通过独立验收并签收（**76 / 77 工作包 `[x]`**）；仅 `M8-03`（`Q053` 真实 Google/GitHub/One Tap/生产 SMTP/Turnstile/S3-R2/授权镜像仓库/运营方主体签署）因无外部真实凭据按规范保留 `[ ]` 并如实登记于 `qa/provider-matrix.csv`（绝不以本地替身冒充真联调）。
- **本轮实测捕获并闭环修复的真实生产级缺陷（6 项）**：
  1. `P0` `Button.tsx` 导出 `buttonClasses()` 致 Next.js 16 SSR Client Reference 500 → 抽离无 `"use client"` 的 `src/ui/primitives/button-styles.ts` 并更新 `credits`/`maintenance`/`not-found`/`error` 直接导入，实测 standalone SSR chunk 零残留。
  2. `P0` Windows `.next/standalone` 漏追踪 `sharp` `libvips` DLL 致 `/api/og/topic/[id]` 500 → `next.config.ts` 增加 `outputFileTracingIncludes`，实测 `libvips-42.dll` (19.2 MB) / `libvips-cpp-8.18.8.dll` (334 KB) 均已入包。
  3. `P0` `.gitignore` 未锚定根目录误伤 4 条正式源码路由（`src/app/api/growth/history/route.ts`、`src/app/growth/history/page.tsx`、`src/app/api/uploads/{route,[id]/route}.ts`）→ 锚定 `/data/`、`/backups/`、`/uploads/`、`/tmp/`、`/history/`，实测 `src/` 零误伤且根目录 `/history/` 与 `.env` 严格忽略。
  4. `P1` 320px 移动端顶栏横向溢出 32px 且未登录「注册」挤窄品牌 → `SiteHeader.tsx` 窄屏断点 + 外层 `<span className="hidden sm:inline-flex">`，`SiteBrand.tsx` 移动端 `line-clamp-1`。
  5. `P1` `.of-prose` 表格边框/间距与 `pre` 右侧复制按钮遮挡 → 补齐 `globals.css` 表格网格线/横滚/标题间距与 `pre` `padding-right: 60px`，`layout.tsx` 补齐 `metadataBase`。
  6. `P1` `tests/integration/m6-privacy-outbound.test.ts` `afterAll` 漏清 `outbox (link.reported)` → 补全 `aggregate_id` / `payload->>'caseId'` / `payload->>'linkId'` 清理条件并清理残留行。
- **最终验收证据（均 exit 0）**：
  - `pnpm verify:contracts`：PASS（180 paths / 210 operations / 210 unique operationIds, 16 settings sections, 0 conflicts, 0 `z.any()`）
  - `pnpm typecheck` & `pnpm lint`：0 error / 0 warning
  - `pnpm vitest run --no-file-parallelism`：**36 files / 260 tests passed**（含 `qa/outbound-cases.json` 16/16、`m6-privacy-outbound` 6/6 复跑通过）
  - `pnpm build` & `pnpm worker:build`：PASS（Next.js 16.5.3 standalone + Worker TS）
  - `pnpm exec playwright test`（Chromium 161 / Firefox 162 / WebKit 27.2，生产 standalone）：**29 passed / 4 skipped / 0 failed**（零 console error / 零 pageerror / 零 `>=500` 响应 / 原 `metadataBase` 告警清零）
  - 真实浏览器截图：`artifacts/2026-12-28/*.png` 共 14 张全部经主控与 `verifier` 逐张 `read_file` 视觉复核通过
  - PG 86 表全查：全部业务表为 `0`（`outbox=0`, `idempotency=0`, `users=0`, `topics=0`, `comments=0`, `releases=0`, `giveaways=0`），`settings` 保持 `site.name=OpenForum`、`site.public=false`、`features.giveaways=false`（`revision=1`），4 隔离容器均健康运行于 `127.0.0.1`。
- **模型合规**：全程恢复后仅使用 Gemini 模型，Claude 模型零启用。


## 2026-12-29 00:20 +08:00 · 规范暂停断点（RC.2.1 · Gemini 5小时额度剩余 7%，触发 ≤ 10% 保护红线）
- **暂停原因**：`swarm{action:"models"}` 实测 Gemini 系列全部模型当前 `quota_remaining` 已降至 **`7%`**（重置时间 `2026-12-28T19:03:29Z` / 北京时间 `2026-12-29 03:03:29`），已低于用户设定的 **5 小时额度 ≤ 10% 规范暂停红线**。严格执行：**Claude 模型全程零启用**，立即保存断点暂停，不启动新构建或重型测试。
- **分支与保护状态**：
  - `main` 基线：`d6b15746c0d38bec636dc7ee09631588b2e53417`（与 `origin/main` 一致，未修改、未强推、未合并）。
  - 当前工作分支：`fix/rc1-integration`，HEAD：`8f69823359a45b6b73c84b2845a2c12aad9ebf21`（已提交 RC.1 全部 26 条缺陷整改、`docs/RC1-*.md`、Worker/Updater 纯 ESM 构建、Dockerfile/Compose/CI 整改，提交前全量验证均 exit 0：contracts 180 paths/210 ops、typecheck/lint 0/0、worker/updater/web build PASS、22 单元 / 184 tests PASS、18 集成 / 100 tests PASS）。
  - 原开发 Docker 容器健康运行（`openforum-postgres` 5434、`openforum-redis` 6381、`openforum-meilisearch` 7702、`openforum-mailpit` 1027/8027）；RC.2 临时隔离环境 `openforum_rc2_clean` 与 `_rc2_clean_verify` 已清理完毕，零残留影响原环境。
- **已完成但尚未提交的工作树变更（RC.2 验收产物 + RC.2.1 待验证修复）**：
  - **已修改（7 个文件，RC.2.1 修复尚未执行回归测试）**：
    - `src/app/api/auth/context/route.ts`（`RC2-F005`：已有合法 CSRF Cookie 时复用，避免并发覆写导致 403 `CSRF_INVALID`）
    - `src/modules/identity/registration.ts`（`RC2-F004`：必选条款查询兼容 `mandatory = true OR slug IN ('terms', 'privacy', 'guidelines')`）
    - `src/modules/moderation/cases.ts`（`RC2-F001` 主题/评论 `approve` 回填 `outbound_links` 与 `/jump/{ref}`；`RC2-F008` 主题 `approve` 补发标签计数/`topic.published`/`content.matured`/`first_topic` 任务事件，评论 `approve` 补发 `comment.published`）
    - `src/modules/site/repository.ts`（`RC2-F003`：`isProduction` 改为 `APP_ENV === "production"`）
    - `src/ui/forum/TopicDetailClient.tsx`（`RC2-F007`：点赞/反对按钮补齐动态 `aria-label`）
    - `src/ui/privacy/CookieConsentBanner.tsx`（`RC2-F005` 改用 `getCsrfToken()` 单例；`RC2-F006` 底部贴边 `fixed inset-x-0 bottom-0 z-40`）
    - `tests/e2e/rc2-user-journeys.spec.ts`（RC.2 真用户 E2E 用例调整）
  - **未跟踪（RC.2 验收报告与 11 张真实浏览器截图）**：
    - `docs/RC2-DOCKER-ACCEPTANCE.md`
    - `docs/RC2-E2E-REPORT.md`
    - `docs/RC2-RELEASE-READINESS.md`
    - `artifacts/rc2/`（`rc2-01`..`rc2-06`, `rc2-08`, `rc2-11`..`rc2-14` 共 11 张 `.png`）
- **无损恢复第一步（额度重置后执行）**：
  1. 先查 `swarm{action:"models"}` 确认 Gemini 额度恢复。
  2. 执行全量回归验证上述 7 个已修改文件（注意排查 `cases.ts` 与测试夹具一致性）：
     `pnpm verify:contracts && pnpm typecheck && pnpm lint && pnpm worker:build && pnpm updater:build && pnpm test && pnpm test:integration && pnpm build`
  3. 视情况补跑针对 `RC2-F001/F005/F008` 的精准断言并核验 PG 业务表 / Mailpit / Meilisearch 零残留。
  4. 在 `docs/RC2-E2E-REPORT.md` 与 `docs/RC2-RELEASE-READINESS.md` 末尾补记「RC.2.1 修复与复验状态」（诚实区分已本地回归 vs 待二次干净 Docker E2E / Staging 双管理员开奖闭环 vs `RC2-OPS-01..06` vs 外部真实凭据 `PENDING_REAL_CREDENTIALS`），同步更新 `TASKS.md` / `qa/provider-matrix.csv`。
  5. 在 `fix/rc1-integration` 本地提交（**绝不合并 `main`、绝不 push**），发出不含 `@` 的 `[done]` 收官通知后输出最终全量汇报等待用户确认。


## 2026-12-29 03:25 +08:00 · RC.2.1 全量复测收官完成（GO FOR STAGING）
- **最终结论**：**具备进入 Staging 条件（GO FOR STAGING）**。RC.1 全部 **26 条缺陷**（commit `8f69823`）、RC.2/RC.2.1 全部 **9 项业务缺陷**（`RC2-F001..F009`，commits `0ee267c` / `b761153`）与 **6 项运维优化**（`RC2-OPS-01..06`）已全部闭环并通过干净隔离 Linux Docker 全栈复测。
- **关键实测结果（全部 exit 0）**：
  - 静态与构建：`verify:contracts`（180 paths/210 ops）、`typecheck`、`lint`、`worker:build`（197 文件）、`updater:build`（13 文件）、`next build`、`compose config --quiet`
  - 单元与集成：23 单元 / **187 passed** + 19 集成 / **102 passed**（含新增 `tests/unit/rc2-fixes.test.ts` 与 `tests/integration/rc2-fixes.test.ts`，覆盖 `RC2-F001`/`F004`/`F005`/`F008`/`F009`/`OPS-01`/`OPS-02`）
  - 全新隔离 Linux Docker（`openforum_rc2_1`）：`web: 466MB`、`worker: 1.17GB`（-300MB）、`updater: 1.17GB`（-300MB）；**7/7 容器全部 `Up (healthy)`**（含 `worker` 新增心跳探针）；宿主机带 RFC5322 显示名与 `MAILPIT_SMTP_PORT=11028` 执行 `pnpm site:claim` 直投 Mailpit；`worker` 容器内直接执行 `node dist/worker/src/cli/reconcile.js --no-freeze` 空库与业务态双次 `ok: true`；`web` 日志 **`0`** 条 `pg` 弃用告警。
  - 灾备恢复（RC.2）：AES-256-GCM 加密备份与隔离 `rc2_restored` 恢复 **86/86 表一致 + 5/5 附件 SHA-256 一致**（RPO `36s` / RTO `1.941s`），防覆盖主库护栏与发奖前快照自动冻结保护生效。
  - 真用户 20 项 Playwright E2E（零 Cookie 注入、零直改 DB 造终态）：**Chromium 16/16 块（全部 20 项）一次串联全绿（10.0m）** + **Firefox / WebKit 移动端 390px/320px 2/2 全绿（20.1s）**；Mailpit 实收 **17 封**真实业务邮件；14 张真实截图存证于 `artifacts/rc2/` 并全部经 `read_file` 复核。
- **诚实分列**：
  - 外部真实凭据（Google/GitHub OAuth、Google One Tap、Turnstile、正式 SMTP、S3/R2、授权镜像仓库、运营主体签署）继续保留 `PENDING_REAL_CREDENTIALS` / `PENDING_OPERATOR_SIGN_OFF`（见 `qa/provider-matrix.csv`），`TASKS.md` 中 `M8-03` 保持 `[ ]`。
  - 真实到期自动开奖/递补由 `tests/integration/rc1-worker-e2e.test.ts` 独立真实 Worker 进程实测；CI 远端实跑待合并/推送授权后确认。
  - 视觉复核记录 1 项非阻断观察：`rc2-11`/`rc2-13` 中自定义 16×16 测试 Logo 偶现回退 `alt`/占位图标，待 Staging 排查匿名态/窄屏静态缓存与 `uploads/[id]` 策略。
- **保护与清理**：`main` 仍为 `d6b15746c0d38bec636dc7ee09631588b2e53417` 未动、未合并、未推送远端；`openforum_rc2_1` 及 `_rc2_1_clean_verify` 已彻底清理并移入回收站；原 `openforum-*` 4 容器与 3 命名卷完好健康运行。Gemini 额度剩余 **`80%`**，Claude 全程零启用。


## 2026-12-29 07:29 +08:00 · RC.2.2 CI 修复与 RC.3 UI/UX 全面整改收官（分支 `fix/rc22-ci-brand`）
- **环境与分支**：`d:\Project\www.hellopit.com`，分支 `fix/rc22-ci-brand`（基于 `main` = `origin/main` = `55b95044ffde442f4a9294df1a5a1f407c1f1562`）。**未推送远端、未合并 `main`、未创建 PR、未部署生产环境。**
- **关键提交**：`9762486`（RC.2.2 CI/角色引导）、`b2e3fba`（RC.3.1 品牌素材绑定与上传器）、`a8ff9f2`（RC.3.2 抽奖同步/中文/去重）、`96c3f39`（RC.3.3 版主工作台/总览三分组/分组侧栏）、`48caebf`（RC.3.4 单页隐藏分页/空回复/移动顶栏/Cookie 横幅防遮挡）、`e582490`（RC.3.5 专项 E2E/登录页品牌/极窄屏顶栏/CI 占位主体）、`c55b5d5`（RC.3.6 验收报告与 12 张截图）及本收官文档/QA 同步提交。
- **已验证（全 exit 0）**：
  - `pnpm verify:contracts`（180 paths / 210 ops / 16 settings / 0 conflicts / 0 `z.any()`）、`pnpm typecheck`、`pnpm lint`（0 error / 0 warning）、`pnpm test`（23/23, 187/187）、`pnpm worker:build && pnpm updater:build && pnpm build`
  - 隔离 Linux PG 引导与权限验证（`ops/db/bootstrap-ci-db.sh` 双次迁移/seed 幂等与权限边界拒绝）
  - `pnpm test:integration`（19/19 files, 102/102 tests, 0 skipped）+ `rc3-brand-assets.test.ts`（1/1）
  - Chromium：`rc3-experience-and-a11y.spec.ts`（3/3）+ `01..04.spec.ts`（11/11）；Firefox & WebKit：`rc3-cross-engine.spec.ts`（均 PASS）
  - 3-target Docker build（`web` / `worker` / `updater`）均成功，临时 `:rc3check` 镜像与 `openforum-ci-*` 隔离容器/网络已彻底销毁；原 `openforum-postgres` / `openforum-redis` / `openforum-meilisearch` / `openforum-mailpit` 全部 `healthy` 未受影响。
  - 12 张 `artifacts/rc3/*.png` 与更新后 `06-login-desktop.png` 均经人工视觉复核；原 `artifacts/rc2/` 14 张图完好保留；仓库 `legal/operator.json` 保持全 `null`。
- **诚实标注未完成 / 待验证**：
  - 远端 GitHub Actions：原 run #2（`52398522938`）失败，本地隔离已复现修复，**待用户授权推送远端触发 Actions 复验**。
  - `M8-03` / `Q053`：真实 Google/GitHub OAuth、One Tap、SMTP、Turnstile、S3/R2、授权镜像仓库、运营主体签署保持 `[ ]` / `PENDING`。
- **完整报告**：`docs/RC3-VERIFICATION.md`。
- **下一步**：等待用户审核并授权合并 `fix/rc22-ci-brand` → `main` 与推送至 GitHub 触发 Actions #3 复验。


## 2026-12-29 15:32 +08:00 · RC.3.8 最终补充验收、50 张评审截图与 RC.4 部署准备（待推 Actions #4）
- **分支**：`fix/rc22-ci-brand`（基线 `55b9504`，已推送 `460d62a` 触发 Actions #3：`quality`/`integration` PASS，`docker`/`e2e` 失败待本批修复推送复验）。**不合并 `main`、不建 Release、不部署生产。**
- **本轮新增与修复**：
  - `.github/workflows/ci.yml`：`docker` Job 补 `POSTGRES_PASSWORD` 与 `MEILISEARCH_MASTER_KEY` 占位非真实值；`e2e` Job 补 `fonts-noto-cjk`、统一 Phase 1 standalone 启动 cwd，并对 Phase 1/2 失败附加脱敏尾部 120 行 `$GITHUB_STEP_SUMMARY`。
  - `src/ui/admin/format.ts` & `src/ui/admin/views/MailView.tsx`：补齐审核枚举与邮件日志模板/状态全中文化。
  - `src/ui/giveaways/GiveawayDetailClient.tsx` & `src/ui/giveaways/GiveawayEntryCard.tsx`：将 `router.refresh()` 包裹入 `React.startTransition(...)`，消除 Firefox 跳转中断 RSC 流的 `Error in input stream` 异常。
  - 新增 `tests/e2e/rc38-comprehensive-and-screenshots.spec.ts`、`tests/e2e/rc38-cross-engine-auth.spec.ts`、`tests/integration/rc38-giveaway-expiry.test.ts`、`docs/RC4-STAGING-PREPARATION.md` 与 `artifacts/rc3-final/`（50 张自然中文截图 + `README.md`）。
- **已验证（全 exit 0）**：
  - `rc2-user-journeys.spec.ts`（Chromium，隔离库 `openforum_rc38_journeys`）：**16/16 块（全部 20 项闭环，10.1m）**。
  - `rc38-comprehensive-and-screenshots.spec.ts`（Chromium，隔离库 `openforum_rc38_final`）：**1/1（8.9m，40 主题分页 + 双管理员审核 + 50 截图）**。
  - `rc38-giveaway-expiry.test.ts`：**1/1（542ms，真实调度开奖→过期→2 轮候补递补）**。
  - `rc38-cross-engine-auth.spec.ts`：**Firefox 1/1（34.8s，驳回 `cases#5`）& WebKit 1/1（34.5s，驳回 `cases#4`）**，0 pageerror / 0 console.error / 0 5xx。
  - CI `e2e` Phase 1 本地等价复现（`openforum_rc38_fixtures`）：**11/11（1.1m）**。
  - 全量门禁：`verify:contracts`、`typecheck`、`lint`、`test`（23/23, 187/187）、`worker:build`、`updater:build`、`build`；`openforum-rc38-*` 4 容器与网络已清理，原 4 容器健康运行，`legal/operator.json` 保持全 `null`。
- **仍为 `PENDING`**：外部真实凭据（`M8-03` / `Q053` / `qa/provider-matrix.csv`）及真实 Staging 服务器部署。
- **下一步**：提交并常规推送 `origin fix/rc22-ci-brand`，持续跟踪远端 GitHub Actions 直至最终 HEAD 4 Job 全绿后统一汇报。
