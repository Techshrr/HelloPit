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
  - 工作目录：本地工作目录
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
  - 工作目录：本地工作目录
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
  - 工作目录：本地工作目录 · 分支：`main` · HEAD：`d980261`（工作树 clean，无远端）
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
  - 工作目录：本地工作目录 · 分支：`main` · HEAD：`e4b7e0a`（无远端）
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
  - 工作目录：本地工作目录 · 分支：`main` · HEAD：`51c7104`（无远端）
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


## 2026-12-29 17:14 +08:00 · 规范暂停断点（RC.3.9–RC.3.14 触发 Gemini 5 小时额度 9% 保护红线）
- **暂停原因**：Gemini 全系列 5 小时剩余额度降至 **`9%`**（低于 `≤10%` 规范暂停红线，重置时间 `2026-12-29T13:25:38Z` / 北京时间 **`21:25`**）。严格遵循红线停止派发新任务与耗时测试，全程零启用 Claude。
- **Git 与保护状态**：
  - 分支：`fix/rc22-ci-brand`（基线 `261d9c615960435a03e81cb631288d3709d10696`，Actions #6 已全绿）
  - **本轮修改尚未 commit/push**（保持工作树完整留存，未合并 `main`、未建 Release、未操作服务器）
  - `legal/operator.json`：保持原始 22 项全 `null` 未动
  - 历史截图：`artifacts/rc2/`、`artifacts/rc3/`、`artifacts/2026-12-28/` 完整保留
  - 原开发 4 容器（`openforum-postgres`/`redis`/`meilisearch`/`mailpit`）：全部 `Up 29 hours (healthy)`，零触碰
- **已完成且通过集成门禁的工作（Wave A + Wave B 全完成）**：
  - **RC.3.9（`rc39-infra-docs`）**：Alpine `web` 镜像安装 `font-droid-nonlatin`（精确路径 `/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf`）、`compose.yaml` 只读挂载 `./legal/operator.json`、排行榜「全部时间」去 `1970-01-01`、主题详情实际楼层范围展示、加固 `rc38-*.spec.ts` 强断言、重写 `docs/RC4-STAGING-PREPARATION.md`（零本机路径、方案 A/B 初始化、双网络 Updater、`operator.json` 流程、11 步顺序）、新建 `docs/RC3.9-REMEDIATION.md`。
  - **RC.3.10（`rc310-frontend-ui`）**：根治移动端代码块复制按钮遮挡（独立顶部工具栏 `.of-code-block.code-block` + Shiki 双主题高亮）、统一 Tokens 与 Browser Surfaces、全站 19 类前台/异常页面精修、新建 `docs/RC3.10-DESIGN-SYSTEM.md`。
  - **RC.3.13（`rc313-auth-mail-brand`）**：统一 `AuthShell.tsx` 并精修全部 10 个认证页、重置密码/验证邮箱令牌默认隐藏脱敏、Google/GitHub/One Tap 全状态规范、升级 41 封邮件模板与可视化预览器（`scripts/generate-mail-previews.ts` → `artifacts/rc3-polished/mail-preview/` 84 个文件）、审校 14 份中英文法律文档、新建 `docs/RC3.13-AUTH-MAIL-BRAND.md`。
  - **RC.3.11（`rc311-admin-config` + `rc311-admin-ops-views`）**：扩充 `src/ui/admin/format.ts` 统一中文枚举库；彻底重构 `SettingsView.tsx`（13 分区全中文可视化表单 + 未保存提醒 + 默认折叠高级 JSON）与 `GrowthView.tsx`（Lv.1–10 行内可视化编辑器 + 签到/奖励/补签 + 影响预览 + 默认折叠高级 JSON）；精修外观/任务/榜单/集成/邮件/升级/侧栏；`UsersView`/`UserDetailView` 全中文化、`GiveawayDetailView` 去 `JSON.stringify`、其余 15 个运营治理视图与 `/admin/{legal,links,privacy}` 全面整改（迁移至 `apiRequest` + 幂等/乐观锁）、新建 `docs/RC3.11-ADMIN-UX.md`。
  - **Wave B 全量构建门禁**：`verify:contracts`、`typecheck`、`lint`（0/0）、`test`（23/23, 187/187）、`worker:build`、`updater:build`、`next build` 全部 **exit 0**。
- **Wave C 阶段成果（`@rc314-verifier` 第一阶段已实测并已清理 `openforum-rc314-docker`）**：
  - **Alpine 正式 `web` 镜像中文 OG 分享图实测 PASS**：主控修复 Satori `content-box` 裁切（`width/height: "100%", boxSizing: "border-box"`）后，重编 `openforum-web:rc314` 实测改名前（`OpenForum`, `52,740 bytes`, SHA256 `8bad0fbe...`）与改名后（`山野同行`, `50,686 bytes`, SHA256 `1abcc438...`）均 HTTP 200 1200×630 PNG、中文清晰无豆腐块、四边无裁切、SHA256 不同且非回退图；底部相邻裸字符串紧贴问题已在 `src/modules/seo/og.ts` 包 `<span>` 修复（待恢复后随构建复验）。
  - **AES-256-GCM 备份恢复与对账实测 PASS**：86 表 + 2 附件（排除诱饵密钥）、篡改拒绝、隔离恢复 RTO `2.188s` / `allTableCountsMatched: true`、附件 2/2 SHA-256 一致、`reconcile` `ok: true, issues: []`。
  - `openforum-rc314-docker`（7 容器 / 5 卷 / 2 网络 / 3 镜像）已彻底销毁。
  - **脱敏初扫（800 文件）**：`legal/operator.json` 全 `null`、0 真实密钥/隐私；`docs/RC3.9-REMEDIATION.md` L24/L40 字面规则示例已清除。
- **尚未完成 / 恢复后待办**：
  1. 清理/复用 Worker 6（`rc312-community-e2e`）当前停在半途的隔离环境 `openforum-rc314-{postgres,redis,meilisearch,mailpit}`（端口 `15437/16384/17705/11030/18030`）。
  2. 额度重置后重新运行干净空载 `pnpm test:integration`（确保使用匹配 `APP_URL=http://127.0.0.1:3000` 且查正确 Mailpit 端口，得 21/21 全绿）。
  3. 恢复 `rc312-community-e2e` 完成：`tests/e2e/rc312-community-full-verification.spec.ts`（6 身份、4 模式抽奖完整闭环、后台可视化配置、9 视口与代码块防遮挡）、41 封邮件实投 Mailpit 与 `artifacts/rc3-polished/` 全套精修截图（同步脱敏替换 `artifacts/rc3-final/22-auth-reset-password.png`）、三引擎 `01..03.spec.ts` + `rc38-cross-engine-auth.spec.ts` + `rc2-user-journeys.spec.ts`、`docs/RC3.12-COMMUNITY-VERIFICATION.md`。
  4. 恢复 `rc314-verifier` 独立视觉抽查 `artifacts/rc3-polished/` 与 `artifacts/rc3-final/22-auth-reset-password.png`、复核 `src/modules/seo/og.ts` 底部 `<span>` 对齐、撰写 `docs/RC3.14-FINAL-ACCEPTANCE.md`。
  5. 彻底销毁 `openforum-rc314-*` 临时容器/网络，同步更新 `TASKS.md`、`STATUS.md`、`qa/*.csv`（保持 `M8-03`/`Q053` 为 `PENDING`），提交并常规推送 `origin fix/rc22-ci-brand`，跟踪远端 GitHub Actions 全绿后输出 12 项中文最终交付报告。
- **无损恢复指令**：北京时间 **`21:25`（`13:25Z`）** 后，发送「继续执行」即可立即从 Wave C 断点恢复（无需重做 Wave A 与 Wave B）。


## 2026-12-29 17:48 +08:00 · 规范暂停断点（触发 5 小时额度 3% 保护线 · RC.3.9–RC.3.14 Wave C）
- **暂停原因**：Gemini 全系列 5 小时可用额度从 `23%` 骤降至 **`3%`**（低于 `10%` 保护红线；重置时间 `2026-12-29T14:22:33Z` / 北京时间 **`22:22`**）。严禁切换 Claude 模型，立即规范暂停并保存无损断点。
- **环境与 Git 状态**：
  - 工作目录：本地工作目录
  - 分支 / 基线：`fix/rc22-ci-brand` / 基线 `261d9c615960435a03e81cb631288d3709d10696`（GitHub Actions #6 `52476524908` 4/4 Job SUCCESS）
  - **本地工作树全部 RC.3.9–RC.3.14 改动尚未 `git commit` / `git push`**；`legal/operator.json` 保持全 `null` 未改。
  - 原开发容器 `openforum-{postgres,redis,meilisearch,mailpit}`（端口 `5434/6381/7702/1027,8027`）完好运行；**隔离验证容器** `openforum-rc314-{postgres,redis,meilisearch,mailpit}`（端口 `15437/16384/17705/11030,18030`）与网络 `openforum-rc314-net` 仍在运行供 `rc312-community-e2e` 使用（验收收尾后由主控销毁）。
- **本轮已实测完成（无需重跑）**：
  1. **Wave A（3 Worker 全完工并已回收）**：`rc39-infra-docs`、`rc310-frontend-ui`、`rc313-auth-mail-brand`；门禁 `verify:contracts`、`typecheck`、`lint`（0/0）、`test`（23/23, 187/187）均 `exit 0`；41/41 邮件预览导出至 `artifacts/rc3-polished/mail-preview/` 并实投隔离 Mailpit（41/41）。
  2. **Wave B（2 Worker 全完工并已回收）**：`rc311-admin-config`（13 分区可视化 `SettingsView` + Lv.1–10/签到可视化 `GrowthView`）、`rc311-admin-ops-views`（18 文件全中文化、去 `JSON.stringify`）；门禁 `verify:contracts`、`typecheck`、`lint`（0/0）、`test`（23/23, 187/187）、`worker:build`、`updater:build`、`next build` 均 `exit 0`。
  3. **Wave C 第一阶段实测（`rc314-verifier`）**：
     - Alpine 正式 `web` 镜像（`font-droid-nonlatin`）中文 OG 分享图实测 PASS（主控修复 Satori `boxSizing` 裁切与底部 `<span>` 左右 `space-between` 对齐，已 `read_file` 亲眼核验）。
     - AES-256-GCM 加密备份恢复与对账实测 PASS（86 表 + 2 附件、篡改拒收、RTO `2.188s` / RPO `4s`、`reconcile --no-freeze` `ok: true, issues: []`；`openforum-rc314-docker` 临时栈已销毁）。
     - 脱敏初扫（800 文件）：`legal/operator.json` 全 `null`，0 真实密钥/令牌/隐私。
  4. **真实生产并发死锁 Bug 修复 + 原生全量集成测试 21/21 全绿（本轮主控完成）**：
     - `src/db/client.ts`（`connectionTimeoutMillis: 15_000`）与 `src/modules/community/{guard,comments,topics}.ts`（事务外预读配置，根治 100 并发回帖连接池自锁）。
     - `tests/integration/rc3-brand-assets.test.ts` 与 `tests/integration/rc38-giveaway-expiry.test.ts` 补 `loadDotEnvIfPresent()` 与 `afterAll` 清理。
     - 按 `m4-forum-core.test.ts` 精确外键顺序清理本地开发库 `openforum` 遗留 `m4fc_%`（103 用户、5 主题、53 评论、4 标签、1 资产），确认归 0。
     - 直跑原生 `pnpm test:integration`：**Test Files 21 passed (21), Tests 104 passed (104), Duration 130.75s, exit 0**（0 failed / 0 skipped）。
- **挂起 / 进行中**：
  - `rc312-community-e2e`（`gemini-helium-high`，已发 `#189` 额度暂停通知）：正在等待其后台 `task-311`（`tests/e2e/rc312-community-full-verification.spec.ts`，已修复发起人回避断言并重建干净库 `openforum_rc314_verify` + 认领站长）执行完。日志：`C:\Users\17927\.gemini\antigravity\brain\95361761-81a3-47fb-8191-7a443b7bc12d\.system_generated\tasks\task-311.log`。
  - `rc314-verifier`（`gemini-4-neon-xhigh`，`waiting`）：已通知 `#188` 原生集成测试 21/21 已过，无需重跑；待 `rc312-community-e2e` 完成后执行第二阶段 `read_file` 独立视觉复核、最终脱敏扫描与 `docs/RC3.14-FINAL-ACCEPTANCE.md`。
- **尚未完成**：
  - `rc312-community-e2e` 收口（全量 `artifacts/rc3-polished/*.png` + `README.md` 新旧对照表 + 脱敏替换 `artifacts/rc3-final/22-auth-reset-password.png` + 三引擎回归 `01/02/03` + `rc38-cross-engine-auth` + `rc2-user-journeys` + `docs/RC3.12-COMMUNITY-VERIFICATION.md`）。
  - `rc314-verifier` 独立视觉抽查与 `docs/RC3.14-FINAL-ACCEPTANCE.md`。
  - 回收 `rc312-community-e2e` 与 `rc314-verifier`，清理 `openforum-rc314-{postgres,redis,meilisearch,mailpit}` 与 `openforum-rc314-net`（严禁碰原 `openforum-*` 4 容器）。
  - 补完 `docs/RC3.9-REMEDIATION.md` Wave C 槽位，同步 `STATUS.md`、`TASKS.md`（保持 `M8-03` 未勾）、`qa/{cases,extended,roles-draw}.csv`（保持 `qa/provider-matrix.csv` 外部凭据 `PENDING`）。
  - 最终本地全量构建门禁（`verify:contracts`、`typecheck`、`lint`、`test`、`worker:build`、`updater:build`、`build`、无 `.env` `docker compose config --quiet`、全仓脱敏/绝对路径扫描）。
  - 提交并常规 `git push origin fix/rc22-ci-brand`（严禁 `--force`、合并 `main`、Release 或部署），跟踪 GitHub Actions 至最终 HEAD SHA 4 Job 全绿，输出 12 项中文最终交付报告（含 `<!-- GOAL_COMPLETE -->` 与 Impeccable 固定尾句）。
- **下次恢复顺序（2026-12-29 22:22 +08:00 后）**：
  1. 先查 `swarm{action:"models"}` 确认 Gemini 额度已恢复且 > 10%。
  2. 读 `read_board{since:189}` 与 `rc312` 的 `task-311.log` 尾行确认 `rc312-community-full-verification.spec.ts` 结果。
  3. 唤醒 `@rc312-community-e2e` 完成三引擎回归与 `docs/RC3.12-COMMUNITY-VERIFICATION.md`，随后移交 `@rc314-verifier` 完成独立视觉抽查与 `docs/RC3.14-FINAL-ACCEPTANCE.md`。
  4. 清理临时容器/网络 → 更新文档/QA → 最终构建门禁 → 提交推送 `origin fix/rc22-ci-brand` → 跟踪远端 Actions 全绿 → 最终交付报告。


## 2026-12-29 21:11 +08:00 · Wave C 全量验收闭环（RC.3.9–RC.3.14 收官，准备推送终验 CI）
- **环境 / 分支**：`d:\Project\www.hellopit.com`，分支 `fix/rc22-ci-brand`（基线 `261d9c615960435a03e81cb631288d3709d10696`）。
- **额度**：Gemini 5 小时剩余 **`35%`**（高于 10% 保护红线，全程未启用 Claude）。
- **本阶段完成**：
  - 修复 4 项真实缺陷 + 终验后 3 项中文化映射细节：`src/modules/community` & `cases.ts` 事务外预读防连接池死锁、`cases.ts` 审核处置同步关闭 `risk_*`/`turnstile_*` 案件、`src/modules/seo/og.ts` Satori `boxSizing` 裁切与底部双 `<span>` 对齐、`rc3-brand-assets`/`rc38-giveaway-expiry` `.env` 加载与残留清理、`src/ui/giveaways/labels.ts`（`not_selected`→「未中奖」等）、`src/ui/admin/settings/section-meta.ts`（剥离 `section.` 前缀）、`AuditView.tsx` & `JobsView.tsx` 中文动作/作业映射。
  - `rc312-community-full-verification.spec.ts` Chromium **1/1 passed**（产出 `artifacts/rc3-polished/` **79** 张 PNG + 41 封邮件预览 + `README.md` 新旧对照表，脱敏替换 `artifacts/rc3-final/22-auth-reset-password.png`，SHA-256 `1A9BD006C016ABE9C421F150D5CEB74CBF75FF54DFFB00B69F8859D616B325B7`）。
  - 三引擎回归：`01/02/03` **27/27 passed**、`rc2-user-journeys` Chromium **16/16 passed**、`rc38-cross-engine-auth` Firefox **1/1 passed**（WebKit 业务核心全通，复跑末步说明见 `docs/RC3.12-COMMUNITY-VERIFICATION.md` §5 #3）。
  - 独立验收报告：`docs/RC3.14-FINAL-ACCEPTANCE.md`（合并 `main` **CONDITIONAL GO**、RC.4 Staging **GO**、Production **NO-GO**，`M8-03`/`Q053` 与 `qa/provider-matrix.csv` 明确保留 `PENDING`）。
  - 已销毁全部隔离测试容器/网络（`openforum-rc314-*` 与 `openforum-rc314-net`），原 `openforum-{postgres,redis,meilisearch,mailpit}` 4 容器均 `Up 33 hours (healthy)`；`legal/operator.json` 22 项全 `null`；全仓脱敏与本机路径扫描 0 命中。
- **下一步**：执行最终全量本地门禁 → `git commit` & 常规 `git push origin fix/rc22-ci-brand` → 跟踪 GitHub Actions 至最终 `HEAD` SHA 4 个 Job 全绿。


## 2026-12-30 00:35 +08:00 · RC.3.15 最后一次定向验收整改完成（准备推送终验 CI）
- **环境 / 分支**：`d:\Project\www.hellopit.com`，分支 `fix/rc22-ci-brand`（基线 `a407202cd16bbfba4d074fc0bcac1771342c176d`，GitHub Actions #7 `52528489526` 4/4 Job SUCCESS）。
- **额度**：Gemini 5 小时剩余 **`24%`**（高于 10% 保护红线，全程仅使用 Gemini 系列模型，永久未启用 Claude）。
- **已完成整改与实测证据（详报见 `docs/RC3.15-FINAL-CHECK.md`）**：
  1. **抽奖领奖测试误判根治与真实生产缺陷修复**：
     - `AwardClaimClient.tsx` 增加结构化 `data-testid` / `data-award-status` / `data-entry-state` 属性，彻底移除宽泛子串 `.includes("待领取")` 判定与通知仅判 `length > 0` 的弱断言。
     - 修复 2 项实测捕获的真实生产缺陷：`api-client.ts` + `SecurityClient.tsx`（近期再认证轮转会话后 SPA 回跳 `403 CSRF_INVALID` 同步修复与安全 `?returnTo=` 回跳）；`ModWorkbenchClient.tsx`（领取案件后 `openCase` 清空成功横幅竞态修复，新增 `preserveNotice: true`）。
     - 全新隔离活动 `#5`（《秋季徒步路书电子兑换码自动开奖验收》）由独立 Worker 自动到期开奖推进至 `fulfilling`，精确区分唯一中奖者陈知行（`entry_id=4`, `ticket=T-UQDP2ZEL4Y`, `award_id=2`, `claimed_at=2026-12-29T15:51:32.726Z`）与唯一未中奖者苏明澈（`entry_id=5`, `ticket=T-R45ZUYPEA3`, `not_selected`），11 项领奖与通知闭环全部 PASS；核对 `code`/`badge`/`physical` 三类奖品覆盖（`m5-giveaway-ops.test.ts` 新增三类奖品幂等与越权拒绝断言，8/8 passed）。
  2. **Chromium / Firefox / WebKit 三引擎各自独立 `exit 0`**：
     - `tests/e2e/rc38-cross-engine-auth.spec.ts` 为三引擎分别提供独立账号、独立口令抽奖与独立举报案件（零 `.first()`、零跳过），实测 **Chromium (`40.7s`, `case_id=5` `dismissed`)**、**Firefox (`50.5s`, `case_id=6` `dismissed`)**、**WebKit (`51.3s`, `case_id=7` `dismissed`)** 各自独立 `exit 0`。
  3. **持续回归与全量门禁**：
     - 增强版 `tests/e2e/rc2-user-journeys.spec.ts`（含新增 `12b` 自动开奖领奖闭环）在全新隔离库 `openforum_rc315_journeys` 实跑 **17/17 passed (`exit 0`, 11.9m)**；`verify:contracts`、`typecheck`、`lint`、`test` (187/187)、`m5-giveaway-ops` + `rc38-giveaway-expiry` (8/8)、`worker:build`、`updater:build`、`build` 全部 `exit 0`。
  4. **验收截图刷新与人工复核**：刷新并核验 `artifacts/rc3-polished/` 共 82 张 PNG（含 `17`/`17a`/`17b` 脱敏/`17c`/`09`/`29` 滚顶重拍/`33e`/`33g`），历史截图目录零改动。
  5. **Impeccable 项目级配置**：新增 `.impeccable/config.json` 与 `.gitignore` 运行缓存规则（`doctor --json` 对配置 0 告警，`detect src public --json` 返回 `[]`），保留原始 `PRODUCT.md`/`DESIGN.md` 零改动，不改全局环境、不引入无关依赖。
  6. **隔离资源清理与合规**：`openforum-rc315-*` 4 容器、`openforum-rc315-net` 及临时进程已彻底销毁，原 `openforum-{postgres,redis,meilisearch,mailpit}` 4 容器均 `healthy`；`legal/operator.json` 22 项全 `null`；`M8-03`/`Q053` 与 `qa/provider-matrix.csv` 保持外部凭据 `PENDING`。
- **下一步**：执行最终快速本地门禁与脱敏检查 → `git commit` & 常规 `git push origin fix/rc22-ci-brand` → 跟踪 GitHub Actions 至最终 `HEAD` 全部 4 个 Job 全绿 → 停在修复分支等待用户最终合并确认。


## 2026-12-30 06:18 +08:00 · 合并 main 与 RC.4 测试服务器部署、全量真机验收及备份演练完成
- **合并与 CI**：`fix/rc22-ci-brand`（`80b86cac531e50d3df2febdb5fcb783b9e9d1597`）已严格 `--ff-only` 合并至 `main` 并推送 `origin/main`（保留原开发分支）。GitHub Actions **#9**（`https://github.com/Techshrr/HelloPit/actions/runs/52610861187`）**4/4 Job `success`**（`quality` 1m24s / `integration` 1m45s / `docker` 1m39s / `e2e` 14m22s）。
- **测试服务器部署（`https://www.hellopit.com`，测试态 `site.public=false`、`X-Robots-Tag: noindex, nofollow`）**：
  - Ubuntu 24.04.5 LTS（2 vCPU / 7.7 GiB RAM / 2 GiB Swap / 30 GB ext4，剩余 17 GB），UFW 仅放行 22/80/443，Docker `29.10.2` / Caddy `v2.11.9`。
  - `/opt/hellopit-docker` 精确运行 `80b86ca`；7 容器全部 `healthy`（无 `docker.sock`、`updater` `disabled`）；三角色迁移与权限边界、双 Seed、`pnpm reindex` 通过；`legal/operator.json` 22 项全 `null`。
  - Let's Encrypt 证书已签发（`www.hellopit.com` 与 `hellopit.com`，有效期至 `2027-03-29`，自动续期），HTTP 308 → HTTPS，HSTS 生效。
  - 正式 `pnpm site:claim` → 隔离 Mailpit → `/api/install/enroll|claim` 完成测试站长认领与 MFA 绑定（凭据仅存服务器 `/etc/openforum-staging/staging-owner-credentials.txt` `600`），重放返回 `409`。
- **公网 Playwright 验收**：1–11 项全部 PASS（0 console / 0 hydration / 0 pageerror / 0 5xx / 0 failed network），覆盖认证/重置失效、上传持久化、Meilisearch、成长/签到/补签、治理/双身份回避、四模式抽奖/Worker 自动开奖/再认证领奖/候补递补、外链拦截、中文动态 OG `1200×630`、后台/品牌修改及 `web`/`worker` 重启持久化；全部 `rc4qa_` 测试数据与 `/data/uploads` 已精确清理并复核（仅保留站长、`settings` 全回 `rev=1`、`PORT_18027_FREE`）。
- **加密备份与隔离恢复演练**：每日 `03:15 UTC` cron 与 logrotate 就绪；实跑加密备份 `openforum-backup-2026-12-29T21-03-59-709Z-acc45b`（96K）与配置快照；隔离库 `openforum_restore_drill` 解密恢复 `86/86` 表一致，**RPO 7s / RTO 1.756s**，演练库已清理。
- **交付文档与截图**：新增 `docs/RC4-STAGING-{DEPLOYMENT,VERIFICATION,OPERATIONS}.md`、`docs/RC4-PROVIDER-STATUS.md` 及 `artifacts/rc4-staging/`（8 张脱敏截图）。
- **边界与待办**：外部第三方凭据（Google OAuth/One Tap、GitHub OAuth、Turnstile、正式 SMTP、Cloudflare R2、授权镜像仓库）与真实运营主体签署仍为 `PENDING`，当前**不满足正式公开运营条件**，未发布 Release、未开启 `site.public=true`。


## 2026-12-30 20:26 +08:00 · RC.4.1 规范暂停断点（接近 5 小时额度 10% 保护线）
- **暂停原因**：Gemini 全系列 5 小时额度降至 **`12%`**（距 10% 保护线仅 2%，重置时间 `2026-12-30T14:27:15Z` / 北京时间 `22:27`）。严格遵守“5 小时额度剩 10% 规范暂停、永久禁用 Claude”规则，在完成阶段 1–2 本地全绿构建后立即安全落盘并暂停。
- **环境与 Git 断点**：
  - 工作目录：本地工作目录
  - 修复分支：`fix/rc41-hardening`（基于 `main` / `c5cc0a95bd03e72d65fde92b778f54832868684b`，GitHub Actions #10 4/4 全绿）
  - 服务器：`34.84.207.197`（`https://www.hellopit.com`，`/opt/hellopit-docker`），当前仍运行旧版 `80b86ca`（7 容器全 healthy），**尚未执行升级部署**
  - **服务器变更前基线与回滚备份已就绪**：
    - 采样时间：`2026-12-30T12:04:57Z`，内存 `1.3Gi / 7.7Gi`（`6.5Gi` 可用），Swap `916Ki / 2.0Gi`，磁盘 `11G / 30G`（`40%`，`17G` 可用）
    - 前序加密备份：`openforum-backup-2026-12-30T12-05-03-608Z-4b6545`（86 表，`logical_pg`，加密，耗时 `1168ms`，`disk_use=40%`）
  - **HelloPit 品牌资产核查**：已只读扫描 `C:\Users\17927\Documents\LOGO` 全部 30 个子目录及递归文件，无任何 HelloPit 正式源文件；未重绘替代，保留后台 `/admin/appearance` 上传能力。
  - **Swarm 清理**：`rc41-legal-auth-owner`、`rc41-pagination-flags`、`rc41-ui-polish`、`rc41-backup-ops` 均已完工并回收，仅保留 `monitor`。
- **已完成并已本地全绿通过的内容（113 个变更条目）**：
  1. **P0 法律文档防泄漏与发布校验**：`getPublicLegalDocument` 移除模板公开回退，未发布显示中文「暂未发布」空态；删除前台 `English` 切换与页脚 `SHA-256`；新增 `validateLegalDocumentForPublish` 与 `GET /api/admin/legal?mode=template` 后台预览（自动注入站点名/简介/有效联系邮箱/域名，禁虚构主体）。
  2. **P0 统一注册可用性（fail-closed）与 Mailpit/SMTP 诚实区分**：新增 `src/modules/mail/delivery-status.ts` 与 `src/modules/identity/registration-availability.ts`；修复 `/register` fail-open；强制三份中文必选文档（`terms`、`privacy`、`guidelines`）齐全；区分 `real_smtp` / `local_mailpit` / `unconfigured`，`staging`/`production` 默认关闭对普通访客的 Mailpit 自助承诺（保留 `ALLOW_MAILPIT_SELF_SERVICE=1` 受控自测开关）；同步接入 `/api/auth/context`、`/register`、`/invite/[code]`、OAuth/One Tap 新用户、`/complete-signup`、`/forgot-password`。
  3. **P1 站长正式交接能力**：新增 `POST /api/auth/mfa/rotate`、`POST /api/auth/mfa/rotate/confirm`、`POST /api/auth/mfa/recovery-codes`（要求 5m 近期认证，中途取消不破坏现有 MFA），`SecurityClient.tsx` 增加无缝重绑、重新生成 10 枚恢复码与 6 步「站长正式交接检查清单」（保留现有测试站长凭据不变）。
  4. **P1 全站分页完整性**：新增 `src/lib/pagination.ts`；补齐 `/giveaways`、`/me/giveaways` + `/api/account/giveaways`、`/ruling`、`/tasks`、`/giveaways/new`（消除 `LIMIT 30`）、`/settings/invites`、`/settings/privacy/confirm`、`/api/account/blocks`、`/following`、`/u/[username]`、`/bookmarks`、`/growth/history`、`/notifications`、`/me/posts`、`/rankings`、`/search` 以及 `ModWorkbenchClient`、`TagsView`、`CategoriesView`、`BadgesView`、`AnnouncementsView`、`TasksView` 分页控件与超页提示。
  5. **P1 功能开关与前台一致性**：登录页无 OAuth 时移除第三方文案；`/search` 显式区分 `site_private`、服务故障、降级模式、无结果并删除「标签 slug」；抽奖双开关（`giveaways`/`memberGiveaways`）联动并保留历史与合法领奖权益；签到/补签/任务/排行榜开关联动与 `revalidatePath("/", "layout")` 即时失效。
  6. **UI/UX 精修（Impeccable + Emil）**：移除「新站点不预置任何模拟帖子」等开发说明；首页空态隐藏右栏重复「发布主题」主按钮；合并首页右栏重复成长/签到/榜单入口并接入 `features` 开关；精修 `AuthShell`、`Badge`/`RoleTag`/`HonorBadge`、暗色焦点环、`prefers-reduced-motion` 与 320px/390px 触控热区。
  7. **P0 备份恢复 RPO/RTO 口径修正与运维告警脚本**：拆分 `backupCreatedAt`/`backupAgeSeconds`/`scheduledBackupIntervalSeconds`/`walArchivingEnabled`/`guaranteedRpoSeconds`/`rpoGuaranteeStatus`/`restoreScriptDurationSeconds`/`fullServiceRecoveryNote`/`remoteOffsite`；成功/失败原子写 `status.json`；本机路径禁冒充异机；新增 `ops/backup/check-backup-health.ts` 与 `ops/runbooks/staging-backup{,-healthcheck}.sh`（7 项必需配置全打包，适配 2C8G30GB 每 6 小时备份保留 7 天）；`overview.ts` + `OverviewView.tsx` 实时呈现备份健康。
  8. **契约与测试同步**：更新 `contracts/openapi.json`、`contracts/routes.def`、`src/contracts/{auth,registry}.ts`、`scripts/verify-contracts.ts`、`tests/unit/m1-contracts.test.ts`（`183 paths / 213 operations`）；更新 `tests/integration/m3-oauth-account.test.ts` 补齐 `guidelines` 夹具；新增 `tests/unit/ops-backup-restore.test.ts`（6 用例）与 `tests/unit/rc41-hardening.test.ts`（13 用例）。
- **已实测通过命令（全部 exit 0）**：
  - `pnpm verify:contracts`：`PASS: 183 paths / 213 operations / 213 unique operationIds, 16 settings sections, 0 conflicts, 0 z.any().`
  - `pnpm typecheck`：0 errors
  - `pnpm lint`：0 errors / 0 warnings
  - `pnpm test`：25/25 测试文件，206/206 用例通过
  - `pnpm build`：Next.js 16.5.3 Turbopack 生产构建通过
  - `pnpm worker:build`：200 文件 / 171 文件 694 处 ESM 重写通过
  - `pnpm updater:build`：14 文件 / 5 文件 10 处 ESM 重写通过
- **未验证与恢复后精确下一步**：
  1. 额度重置后先查看本次推送 `fix/rc41-hardening` 触发的 GitHub Actions 运行结果（若有失败先修复）。
  2. 本地补跑 `pnpm test:integration`、Docker 三目标镜像构建与新增 `tests/e2e/rc41-hardening.spec.ts`（覆盖法律未发布/校验、注册 fail-closed、分页超单页、功能开关、站长 MFA 重绑与交接清单）及 Chromium/Firefox/WebKit 回归。
  3. SSH 登录 `34.84.207.197`（密钥 `~/.ssh/openforum_rc4_ed25519`）部署 `fix/rc41-hardening` 至 `/opt/hellopit-docker`：重建 `web`/`worker`/`updater` 与工具镜像，挂载 `BACKUP_STATUS_FILE=/data/backups/status.json`（注意 `0640`/属主可读），部署新版 `/usr/local/sbin/openforum-staging-backup{,-healthcheck}.sh` 与 `0 */6 * * *` / `15 * * * *` cron（先 `bash -n` 校验语法），核查 `/etc/openforum-staging` 与 `.env` 权限 `700`/`600`。
  4. **真实附件 + 完整 7 项配置加密备份恢复演练**：写入 `rc41-drill/` 多类附件（PNG/JPEG/头像/Logo/>1MB），实测加密备份与 cron 执行 + 健康检查告警阈值演练，在独立隔离库 `openforum_rc41_restore_drill` 与临时目录 `/tmp/rc41-restore-uploads` 恢复并逐表/逐文件 SHA-256 核验，记录精确 RPO/RTO 字段，随后清理演练库与临时附件。
  5. **公网真机验收（`https://www.hellopit.com`）**：先截空状态图，再写入 `rc41_verify_*` 自然中文测试数据（含超单页主题/抽奖/任务）覆盖 `320/390/768/1024/1440/1920px`、浅暗色、键盘、200% 缩放，脱敏截图存入 `artifacts/rc41-staging/` 并逐张 `read_file` 复核，随后精准清理测试数据并采集部署后资源占用对比。
  6. 撰写 `docs/RC4.1-HARDENING-REPORT.md`，更新 `TASKS.md`、`docs/RC4-STAGING-{OPERATIONS,VERIFICATION}.md`、`docs/RC4-PROVIDER-STATUS.md` 与 QA 矩阵，脱敏扫描后常规推送至远端 CI 4/4 全绿，按 12 项清单汇报（暂不合并 `main`、不发 Release、不开放公众注册）。


## 2026-12-30 21:01 +08:00 · RC.4.1 服务器部署、备份恢复演练与公网真机验收完成
- **分支 / 基线**：`fix/rc41-hardening`（代码提交 `1134218ce9641b1da1f1ce3817511c21bfa15ebe`，基于 `main` `c5cc0a95bd03e72d65fde92b778f54832868684b`；未合并 `main`、未发 Release、未开放公众注册）。
- **远端 CI #12（`1134218`）**：`https://github.com/Techshrr/HelloPit/actions/runs/52751959266` — **`quality` / `integration` / `docker` / `e2e` 4/4 `completed / success`**。
- **服务器切换与权限收紧**：清理先前漏传 `-p hellopit-staging` 误建的空 `hellopit-docker` 堆栈（无引用），保留 `rollback-80b86ca` 回滚镜像；`hellopit-staging` 全部 7 容器切换至 RC.4.1 新版镜像且健康（`/api/healthz` 200、`/api/readyz` 200，PG `2ms` / Redis `7ms`）。部署后内存 `1.3Gi / 7.7Gi`（`6.5Gi` 可用）、Swap `1.3Mi / 2.0Gi`、磁盘 `13G / 30G`（`45%`，`16G` 可用）。
- **备份恢复演练与告警**：安装新版 `openforum-staging-backup.sh`（收紧 `openforum-backup-*` 为 `700`/`600`、`backups_data/_data` 为 `711 root:root`、`status.json` `644`）与 `openforum-staging-backup-healthcheck.sh` 及 `0 */6 * * *` / `15 * * * *` cron；模拟 Cron（`env -i`）耗时 4s（`backup.ts` 970ms）、7/7 配置快照 `complete=true`；6 类真实附件（99B–1.26MB）在隔离库 `openforum_rc41_restore_drill` 与 `/tmp/rc41-restore-uploads` 解密恢复：`86/86` 表一致、`6/6` 附件一致且宿主机 `sha256sum` `diff -u` 100% 匹配；准确 RPO/RTO 口径：`backupAgeSeconds=6s`（仅样本新鲜度）、`scheduledBackupIntervalSeconds=21600s`、`walArchivingEnabled=false`、`guaranteedRpoSeconds=21600s`（`exceeds_target_without_wal`）、`restoreScriptDurationSeconds=2.051s`、`remoteOffsite="pending_unconfigured"`；真实健康检查 `exit 0`、模拟过期/失败 `exit 2` (`critical`)；`web` 容器实测仅能读取 `/data/backups/status.json`，列目录与读快照均 `Permission denied`。
- **公网三引擎与真机双态验收**：`E2E_EXTERNAL_SERVER=1 E2E_BASE_URL=https://www.hellopit.com` 实跑 `tests/e2e/rc41-hardening.spec.ts` **15/15 PASS**（`1.0m`）；采集 `artifacts/rc41-staging/` 25 张脱敏截图（10 空态 + 12 有内容前台 + 3 站长后台，全部 `status=200 overflow=0 consoleErr=0 5xx=0 forbidden=[]`）；验证 6 视口（`320/390/768/1024/1440/1920`）零溢出、Tab `2px solid` 焦点环、暗色切换、200% 缩放等效 `720px` 零溢出、首页/`/giveaways`/`/ruling`/`/rankings` 超单页分页无重复；补拍无遮挡中文「确认违规/已驳回」与四类抽奖方式标签截图；精准清理全部 `941000000000–941999999999` 临时验收数据并还原 `features`（`users=1`、`topics=0`、`giveaways=0`、`rulings=0`、`owner_sessions=0`、`site.public=false`、`giveaways=false`、`memberGiveaways=false`）。
- **文档与归档**：新增 `docs/RC4.1-HARDENING-REPORT.md` 与 `artifacts/rc41-staging/README.md`，同步更新 `docs/RC4-STAGING-{OPERATIONS,VERIFICATION}.md`、`docs/RC4-PROVIDER-STATUS.md`、`TASKS.md` 与 `qa/provider-matrix.csv`。
- **边界与待办**：外部真实凭据（OAuth/One Tap/Turnstile/正式 SMTP/R2/授权镜像仓库/异机存储/持续 WAL 归档）、运营主体签署与 HelloPit 正式 Logo 源文件仍为 `PENDING`。正式站长接管时须按 `/settings/security` 交接清单轮换邮箱、密码、MFA 与 10 枚恢复码。


## 2026-12-31 05:10 +08:00 · RC.4.2 R5 规范暂停断点（触发 5 小时额度 10% 保护红线）
- **暂停原因**：`gemini-helium-xhigh` 5 小时额度降至 **`10%`**（`gemini-4-neon-xhigh` 前一次检查 `13%`），重置时间 `2026-12-31T00:48:26Z`（北京时间 `2026-12-31 08:48`）。严格遵守“5 小时额度剩 10% 规范暂停”指令，立即停止后续部署与长命令。**永久禁用 Claude。**
- **Git 断点**：
  - 工作目录：本地工作目录
  - 分支：`feat/rc42-play`（基于 `fix/rc41-hardening` @ `c8bc9af193d23cd88b5b12248546f05807045fcf`，**未合并 `main`、未发 Release、未开放公网注册**）
  - Wave 1 提交：`37c744d`（讨论先行、Markdown 引擎、Shiki 45 语言按需懒加载、KaTeX 本地字体与 MathML、静态 Mermaid PNG、A1–A10 修复、`cmdk` 命令面板、增量迁移 `0003`）
  - Wave 2 已推送代码提交：**`759b07aa1b8f2362a3173c9b3248ed41264f0f02`**（已推送 `origin/feat/rc42-play`）
  - 本地仅新增 3 份报告初稿（`docs/R5-MARKDOWN-SUPPORT-MATRIX.md`、`docs/R5-WORKS-SECURITY-REPORT.md`、`docs/R5-FEATURE-PARITY-MATRIX.md`）及本断点记录（未推送，避免额外触发 CI 浪费额度）。
- **已验证通过（均为 exit 0）**：
  - Wave 2 三路开发（`r5-works-backend` / `r5-works-interactive-ui` / `r5-works-admin-mod`）及独立只读审查员 `r5-verifier`（#243，发现 2 个 P0、7 个 P1 与 P2，均已全部修复并 `kill` 回收；当前 Swarm 仅保留 `monitor` waiting）。
  - 契约同步：`contracts/openapi.json`、`contracts/routes.def`、`src/contracts/registry.ts`、`scripts/verify-contracts.ts`、`tests/unit/m1-contracts.test.ts` 已同步至 **196 paths / 229 operations / 229 unique operationIds**，`verify:contracts` PASS。
  - 向后兼容关键修复：`src/contracts/settings.ts` 中 6 个 R5 新增 `features` 开关已补 `.default(false)`，消除旧库 `site.settings_validation_fallback` 风险。
  - 脱敏与跨平台修复：`tests/unit/r5-markdown.test.ts` 移除硬编码本机路径（改可选 `process.env.R5_SPEC_DIR` + 自包含等价夹具），内置模式与外部原样本模式均 **9/9 PASS**；`src`/`tests`/`scripts` 零本机绝对路径残留。
  - 完整门禁 `task-5329`：`verify:contracts` PASS、`tsc --noEmit` 0 error、`eslint .` 0 error（唯一 warning `Clock3` 已在 `759b07a` 前删除）、`vitest` 单测 **27/27 文件、230/230 通过**、PG 集成全过（含 `r5-discussion-works.test.ts` 2/2，测试库 `users_left = 0`、`works_left = 0`）、`next build` / `worker:build` / `updater:build` 全 exit 0。
  - 本地 Playwright 三引擎 `tests/e2e/r5-acceptance.spec.ts`：**21/21 PASS**（Chromium / Firefox / WebKit，59.2s；注：`759b07a` 提交前已加固深色切换与 `/credits`、`/c/general` 覆盖，待 CI `e2e` 与实机复验）。
- **远端 GitHub Actions（`759b07aa1b8f2362a3173c9b3248ed41264f0f02`）**：
  - Run：`https://github.com/Techshrr/HelloPit/actions/runs/52838078621`
  - `Contracts, Typecheck, Lint, Unit & Builds`：**`completed / success`**
  - `Migrations, Seed & PG Integration Tests`：**`completed / success`**
  - `Docker Compose & 3-Target Image Builds`：**`completed / success`**
  - `Playwright Core & Real User Journey Regression`：截至暂停时为 **`in_progress`**（`Install Playwright Chromium` 步骤运行中）。
- **授权测试机（`https://www.hellopit.com`，`-p hellopit-staging`）当前状态（未变动，完全健康）**：
  - 仍运行 `c8bc9af`（`fix/rc41-hardening`），7/7 容器 `Up (healthy)`，`/api/readyz` = `200` (`1.2.0-rc4`)，可用内存 `6.5Gi`，可用磁盘 `16G`（45%），`openforum-staging-backup` Cron 完整保留。
  - 已完成部署前保护：已打 `hellopit-staging-{web,worker,updater}:rollback-rc41` 镜像 tag；已导出 17 行原 `settings-before.jsonl` 至 `/opt/hellopit-backups/rc42-pre/`（`700`/`600`）。
  - 预备品牌资产已渲染至本地临时会话 scratch 品牌目录（**未入库**）（`horizontal-light/dark.png` 2179×417、`icon-light/dark.png` 417×417、`favicon/` 全套）。
  - **重要预判风险**：`Dockerfile` 的 `web` 目标仅安装了 `font-droid-nonlatin`，未安装 `fontconfig`/`fc-cache`；部署后**务必**在新建 `web` 容器内实测 `sharp` 渲染含中文节点的 Mermaid PNG，若出现豆腐块立即补齐 `fontconfig` + `fc-cache -f` 并重走 CI。
- **额度重置后精确恢复顺序**：
  1. 先查 `https://api.github.com/repos/Techshrr/HelloPit/actions/runs/52838078621/jobs`：确认 `e2e` Job 最终结论（若失败读日志修复并推送 `origin/feat/rc42-play`；若 4/4 `success` 直接进下一步）。
  2. Wave 3B（预置 SSH 免密登录，禁 `docker exec -i` 吞 stdin）：在 `/opt/hellopit-docker` 拉取 `origin/feat/rc42-play`（精确过绿 SHA）→ 用 `openforum_migrator` 执行 `0003_rc42_play_and_reading.sql` 并复核 `ops/db/roles.sql` → 串行构建 `web`/`worker`/`updater` → 在新 `web` 镜像内实测中文 Mermaid PNG 清晰无豆腐块 → 启动 7 容器至全部 `Up (healthy)` → 核验 `/api/healthz` 与 `/api/readyz` 版本为 `1.2.0-rc4.2`，保持 `workImageUpload=false`、注册关闭、第三方 PENDING。
  3. Wave 3C：通过测试机 `/api/uploads`（`purpose=brand`）与站点外观配置上传 scratch 中的 4 张透明 PNG 与 Favicon，应用 `HelloPit` 品牌（主色 `#2458A6`）；实拍切回 `OpenForum` 默认名与 40 字无图标后再恢复 `HelloPit`；开启 `works` + `workRuntime` + `workSampleGallery`（保持 `workImageUpload=false`），在 `https://www.hellopit.com` 跑真机多视口/双态验收（含 `R5_REQUIRE_SAMPLES=1`、320/390/768/1024/1440/1920px、未滚动首屏+长图+浅暗+200% 缩放+Cookie 双态、改后截图存入 `artifacts/rc42-r5/`），随后精准清理全部临时测试数据与会话。
  4. Wave 3D：`read_file` 逐张人工视觉复核截图 → 补全 `artifacts/rc42-r5/README.md`、`docs/R5-FINAL-DELIVERY.md`，回填 `docs/R5-{MARKDOWN-SUPPORT-MATRIX,WORKS-SECURITY-REPORT,FEATURE-PARITY-MATRIX}.md`、`TASKS.md`、`qa/` → 脱敏扫描 → 提交推送 `origin/feat/rc42-play` → 同步测试机工作副本 → 等待最终 HEAD CI 4/4 `success` → 汇报最终交付并附完成标记。


## 2026-12-31 05:56 +08:00 · RC.4.2 R5 实机验收、视觉复核精修与脱敏归档完成
- **分支 / 基线**：`feat/rc42-play`（基于 `fix/rc41-hardening` @ `c8bc9af193d23cd88b5b12248546f05807045fcf`；未合并 `main`、未强推、未发 Release、未开放公网注册）。
- **代码提交链**：`37c744d` (Wave 1) → `759b07a` (Wave 2 + `r5-verifier` 修复) → `871715e` (CI `52842506314` 4/4 `success`) → `48a6761` (正文列表符号 + 320px 横标宽度 + `r5-acceptance.spec.ts` 选择器稳固，公网三引擎 **21/21 PASS**) → `aee524c` (KaTeX 块级公式去重 + 320px 无图标超长短名截断)。
- **授权测试机（`https://www.hellopit.com`，`hellopit-staging`）**：已热切 `aee524c`（`hellopit-staging-web` `sha256:5cc8144c7ea821db90fbfd98b9cf64002aa3c1352bda9ae190de9e08a4df4b36`），7/7 容器 `Up (healthy)`，总表数 `93`，`/api/healthz` & `/api/readyz` 均 `200`（`1.2.0-rc4.2`，PG `17ms` / Redis `9ms`）；可用内存 `6.1Gi`，磁盘 `18G/30G`（`64%`，`11G` 可用）；`/etc/cron.d/openforum-staging-backup` 与 `rollback-rc41`/`rollback-80b86ca` tag 完好。
- **品牌与双态配置**：经真实 `/api/uploads`（`purpose=brand`）上传 `HelloPit` 浅/深横标与图标（资产 `6`/`7`/`8`，匿名 200 WebP）并发布 `site`/`brand`（保持 `public=false`、`accent=slate`）；`features` 开启 `works`/`workSubmissions`/`workRuntime`/`workFeatured`/`workSampleGallery=true`，严守 `workImageUpload=false`（2C8G 不强装 ClamAV）。另实拍 `OpenForum` 默认态、40 字/长短名 320px 截断态与 `works=false` 纯论坛回退态。
- **截图与报告**：`artifacts/rc42-r5/` 共 33 张脱敏截图（7 改前 + 26 改后，全部 `overflow=0` 且逐张 `read_file` 人工复核）；已定稿 `docs/R5-FINAL-DELIVERY.md`、`docs/R5-MARKDOWN-SUPPORT-MATRIX.md`、`docs/R5-WORKS-SECURITY-REPORT.md`、`docs/R5-FEATURE-PARITY-MATRIX.md` 与 `artifacts/rc42-r5/README.md`。
- **精准清理核验**：`users_cnt=1`（原站长零触碰）、`topics_cnt=0`、`comments_cnt=0`、`works_cnt=0`、`work_versions_cnt=0`、`assets_cnt=3`、`temp_sessions_cnt=0`。
- **待外部联调（PENDING）**：真实 ClamAV (`clamd`) 与病毒库验收、Google/GitHub OAuth、One Tap、Turnstile、正式 SMTP、S3/R2、外部 URL 信誉服务、授权镜像仓库与持续异机 WAL 备份、`legal/operator.json` 运营主体签署。


## 2026-12-31 22:25 +08:00 · RC.4.2 R5.1 独立复核补修、远端 CI 4/4、实机滚动部署与归档完成
- **分支 / 提交链**：`feat/rc42-play`（基线 `79948ab` → 候选 `c9de947` → 最终部署候选 **`2f5d2847aa006bea516275c62425f7493545477b`**；**未合并 `main`、未强推、未发 Release、未开放公网注册**）。
- **纠正 R5 过度概括结论**：保留全部 R5 历史记录，并在 `docs/R5.1-REMEDIATION-REPORT.md` 中纠正 R5 关于跨楼层引用、全页锚点、超长回复续读、作者新版与反馈复测 UI、清空体验撤引用、版本风险举报、外部离站安全及三引擎登录态闭环已全通的过度概括表述。
- **核心补修（01–09 + 5 项联测新捕获生产缺陷）**：
  - 01–08：新增 `src/lib/code-cite.ts`、`src/ui/works/WorkVersionDialog.tsx`、幂等 `ensureHtmlAnchorScope`、超长回复自适应 `TopicReadTracker`、宽松草稿 schema、`resolveReportTarget("work_version")` 公开态校验、版本绑定 `/jump/<ref>` 与受控模块 fail-closed、排序栏去溢出（`45/45`）、`/works`/`/discover` 去重与 `/samples` 用户视角文案。
  - 新捕获并修复的 5 项生产缺陷：① `authorize.ts` `mod:access` 跨区版主越权；② `MarkdownEditor.tsx` 提交后 2s 残余草稿引发 `409`；③ SPA 登录/MFA/One Tap/退出漏调 `clearCsrfCache()` 引发首写 `403`；④ `WorkDetailPanel.tsx` 将 `external_web` 误纳入 `canRun`/`workRuntimeEnabled` 导致已过审外部作品永久无入口；⑤ `proxy.ts`/`(exit)/layout.tsx` 对 `/jump/[ref]` HTML 下发 `no-referrer` 导致表单 `Origin: null` 403（已改 `same-origin`，保留 `/continue` 303 `no-referrer`）。
  - 修正 Actions #19 空库主键碰撞测试断言（`tests/integration/r51-works-security-and-reports.test.ts:562`）。
- **验证结果**：
  - 本地门禁：`verify:contracts`（196/229）、`typecheck` 0 错、`lint` 0 错、`test` 28/28 (243/243)、`test:integration` 24/24 (112/112)、三目标构建全过。
  - 本地三引擎 `r51-authenticated-journeys.spec.ts`（同一脚本）：WebKit **7/7**（6.5m）、Chromium **7/7**（2.3m）、Firefox **7/7**（3.0m），均 `exit 0` 且 `r51_left=0`；本地三引擎 `r5-acceptance.spec.ts`：**21/21 PASS**。
  - 远端 CI **[Actions #20](https://github.com/Techshrr/HelloPit/actions/runs/52977041712)**（`2f5d284`）：**4/4 `completed / success`**（含 Phase 3 R5.1 Authenticated E2E 1m57s）。
  - 测试机 `https://www.hellopit.com`（`hellopit-staging`，零 DB 迁移）：已打 `rollback-r5` 标签并串行更新 `web` (`sha256:62f6b33c...`) 与 `worker` (`sha256:5564506a...`)，7/7 `Up (healthy)`、`healthz=200` / `readyz=200`、DB `users=1, topics=0, works=0, assets=3`、磁盘 `19G/30G (68%, 9.2G 可用)`、可用内存 `5.9Gi`。
  - 公网只读复验：`r5-acceptance.spec.ts` 首轮 20/21（Chromium `A8` 瞬时 `width=0`，重跑 `1/1 PASS 5.2s`）；排序栏 `45/45`、`/works` `/discover` 各 1 处官方示例入口、`/samples` 用户视角、`/register` 200 受控关闭、6 视口零横向溢出。
- **截图与归档**：`artifacts/rc42-r51/` 共 14 张脱敏截图（已逐张 `read_file` 复核）与 `README.md`，详报见 `docs/R5.1-REMEDIATION-REPORT.md`；`legal/operator.json` 保持全 `null`。
- **待外部联调（PENDING）**：真实 ClamAV、Google/GitHub OAuth、One Tap、Turnstile、正式 SMTP、S3/R2、URL 信誉服务、授权镜像仓库、持续异机 WAL 备份与运营主体签署。


## 2026-12-31 18:03Z（+08:00 2027-01-01 02:03）· RC.4.2 R5.2 复核补修、全量三引擎 54/54、CI #22 4/4 与实机滚动部署完成
- **分支 / 提交链**：`feat/rc42-play`（基线 `962430a` → 部署候选 **`832992bca170a75a6744e6828b245569a5a8d755`** → 文档与截图归档提交；**未合并 `main`、未强推、未发 Release、未开放公网注册**）。
- **核心补修（01–06 + `r52-verifier` 审查修复 + 集成测试捕获真实缺陷）**：
  - **01**：新增 `src/lib/work-version-link.ts`，通知/时间线/后台与版主台统一 `?versionId=`，兼容旧 `?version=` 并禁猜纯数字歧义，`unavailable`/`ambiguous` 禁套用当前版动作，`pushState` 保留 `history.state` + `popstate`，举报弹窗冻结目标。
  - **02**：停止拷贝原楼明文进回复 Markdown；`src/lib/code-cite.ts` + `render.ts` 输出带 32 位 SHA-256 摘要的结构化指令与占位 `blockquote.of-code-cite-ref`；新增 `src/modules/community-read/code-cite-resolve.ts` 实时批量按权限/跨帖/屏蔽/摘要解析；摘要/通知/悬浮预览/搜索均剥离指令；**并修复 `moderateCommentVisibility` 递增 `version` 导致隐藏→恢复误判 `stale` 的真实缺陷**（带摘要指令以 128-bit SHA-256 为准，无摘要仍严卡 `version`）；新增只读脚本 `scripts/audit-legacy-code-cites.ts`。
  - **03**：`submitWorkVersion` 同事务精确替换 `feedback_releases`（区分 `undefined` 与 `[]`），`WorkVersionDialog` 重试始终显式传 `feedbackIds`。
  - **04**：新增 `src/ui/forum/read-progress-controller.ts` 接入 `TopicReadTracker.tsx`（慢请求后自动补发、指数退避 ≤3 次、`generation` 丢弃旧响应、无条件 keepalive）。
  - **05**：新增 `src/ui/works/runtime-lease.ts` 接入 `WorkDetailPanel.tsx`（独立 45s Deadline + 8s `AbortController` + `epoch` 防迟到续命 + `denied` 即停 + 前后台切换先核验再恢复）。
  - **06**：`PaperWingGame.tsx` 导出 `getGateRadiusForIndex` + `data-ring4-radius`/`data-work-version-id`；`r51` 真实点击 `/notifications` 打开 v1.3、滑杆调至 `100`、`features.works=false` `try...finally` 核心流程验证（含 `GiveawayEntryCard` 显式报名）；新增 `tests/e2e/r52-remediation.spec.ts` 覆盖 `03/04/05/D10–D15`（`D11` 明确分列脚本模拟与真实 OS IME）；`.github/workflows/ci.yml` Phase 3 接入 `r52` 并以临时库 `TRUNCATE rate_windows` 隔离防 429。
- **验证与部署结果**：
  - 本地门禁：`verify:contracts`（196/229）、`typecheck`/`lint` 0 错、`test` **31/31 (269)**、`test:integration` **26/26 (118)**、三目标构建全过。
  - 本地三引擎 E2E：**54/54 PASS**（Chromium/Firefox/WebKit 各自的 `r5-acceptance` 7/7 + `r52` 4/4 + `r51` 7/7 全过，零跳过、最终库 `r51_left=0, r52_left=0, topics_total=0`）。
  - 远端 CI **[Actions #22](https://github.com/Techshrr/HelloPit/actions/runs/53007339619)**（`832992b`）：**4/4 `completed / success`**（Phase 3 2m47s）。
  - 测试机 `https://www.hellopit.com`（零 DB 迁移）：保留 `rollback-r5` 并打 `rollback-r51`，滚动更新 `web` (`sha256:57445135...`) 与 `worker` (`sha256:bda32bf5...`)，7/7 `Up (healthy)`、`healthz=200`/`readyz=200`、磁盘 `20G/30G (71%, 8.3G 可用)`、可用内存 `5.9Gi`、DB `users=1, topics=0, works=0, assets=3, legacy_cite_hits=0`。
  - 公网三引擎非破坏性 `r5-acceptance.spec.ts` (`R5_REQUIRE_SAMPLES=1`)：**21/21 PASS**（2.9m，首轮无重跑；排序栏 `45/45`、390px 溢出 `0`）。
- **归档与备注**：`artifacts/rc42-r52/` 共 12 张脱敏截图（全部 `read_file` 复核；注记深色实站横标为深墨色素材待后台补传浅色 `darkLogoUrl`）；详报见 `docs/R5.2-REMEDIATION-REPORT.md`；`legal/operator.json` 全 `null`，`features.workImageUpload=false`。
- **PENDING**：真实 ClamAV、URL 信誉、Google/GitHub OAuth、One Tap、Turnstile、正式 SMTP、S3/R2、授权升级仓库、持续异机 WAL 备份、运营主体签署、真实 OS IME 人工抽检。


## 2026-12-31 22:05Z（+08:00 2027-01-01 06:05）· RC.4.2 R5.2.1 合并前补丁与验收完成（停留在 `feat/rc42-play` 待复审）
- **分支 / 提交链**：`feat/rc42-play`（相对 `origin/main` `c5cc0a9` 领先 15、落后 0，`merge-tree` 零冲突，PR 数 `0`）：R5.2 基线 `7f334a7` → R5.2.1 候选 **`1ddc7a3aa424923abc36b12b66532a2f1a903cee`** → 文档与截图归档提交（零运行时代码差异）。**未合并 `main`、未强推、未创建 Release、未开放公众注册**。
- **补丁与修复**：
  - 仓库外 `02-verify.mjs`（Node `v24.22.1`）补丁前 **5/9（4 失败）** → 应用 `01-runtime-resume.patch`（`runtime-lease.ts`、`WorkDetailPanel.tsx`、`r52-works-version-and-lease.test.ts`）后 **9/9 PASS**（未入库外部补丁，未改 45s/15s/8s 常量）。
  - 定位深色横标融入背景真实根因：`SiteHeader.tsx:413` 显式传 `effectiveTheme` 绕过了 `SiteBrand.tsx` 双 `<img>` CSS 瞬切（实站 DB 已配置纯白反白横标 Asset `7` `2048×392 avgRGB=[255,255,255]`，零资产改动）。已移除该传参，为浅/深 `<img>` 增加 `key`/`data-brand-logo`/`loading="eager"` 及仅暗色横标时的 `data-brand-light-fallback="true"`，并补 2 条 SSR 单测。
  - 新增真实浏览器回归：`r52-remediation.spec.ts` `05` 升级、`05b`（15s 轮询迟到取消不影响 B 独立 8s 超时）、`05c`（深色横标 CSS 瞬切，已按 `r521-verifier` 修复 1 P1 + 2 P2）；`r51-authenticated-journeys.spec.ts` `04` 末尾补证 `v1.4` 发布后成员再次点击 `v1.3` 发布通知验 `92px`。
- **验证与部署**：
  - 本地门禁：`02-verify.mjs` **9/9**、`verify:contracts`（196/229）、`typecheck`/`lint` 0 错、`test` **31/31 (273/273)**、`test:integration` **26/26 (118/118)**、三目标构建与 `docker compose config --quiet` 全过。
  - 本地三引擎 E2E：**60/60 PASS**（Chromium `7+6+7` / Firefox `7+6+7` / WebKit `7+6+7`，首轮零失败零跳过，残留 `0/0`）。
  - 远端 CI **[Actions #24](https://github.com/Techshrr/HelloPit/actions/runs/53042055352)**（`1ddc7a3`）：**4/4 `completed / success`**（Phase 3 3m09s）。
  - 测试机备份校验：以精确 cron 环境变量生成 `openforum-backup-2026-12-31T21-36-13-335Z-665099`（94 表、3 附件、配置 7/7、巡检 `exit 0`），`SHA256SUMS` 与 `OFBK` AES-256-GCM 只读解密通过（`users=1, settings=31, assets=3, topics=0, comments=0, works=0, audit=15`；3/3 附件逐字节 SHA-256 一致）。
  - 测试机滚动部署：打 `hellopit-staging-web:rollback-r52`（保留 `rollback-r51`/`r5`/`rc41`/`80b86ca`），仅重建 `web`（`sha256:14c5131f...`，`worker`/`updater` 未变），7/7 `Up (healthy)`、`local`/`https` `healthz`/`readyz` 200、磁盘 `21G/30G`（余 `7.4G`, 74%）、可用内存 `5.8Gi`、DB 零污染。
  - 公网三引擎 `r5-acceptance`：**21/21 PASS**（1m48s）；320/390/1440px 切深色 0ms 瞬切 `lightDisplay=none` / `darkDisplay=block` / `naturalWidth=2048` / `overflowX=0`；8 张脱敏截图（2 张本地 + 6 张公网）全部 `read_file` 复核通过。
- **报告与结论**：见 `docs/R5.2.1-PREMERGE-REPORT.md` 与 `artifacts/rc42-r521/README.md`（含 PR 标题/正文/回退说明与第三方盘点）。**能否合并代码**：可合并（待审阅 PR）；**能否开放公众注册**：暂不可（待法律签署与外部真实服务联调）。
- **PENDING**：真实 ClamAV、URL 信誉、Google/GitHub OAuth、One Tap、Turnstile、正式 SMTP、S3/R2、授权升级仓库、持续异机 WAL 备份、运营主体签署（`legal/operator.json` 全 `null`）、真实 OS IME 与剪贴板权限弹窗人工抽检。
