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
