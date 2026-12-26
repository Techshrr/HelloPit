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
