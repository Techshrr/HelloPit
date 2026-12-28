# RC.2 / RC.2.1 全新干净环境 Linux Docker 部署与隔离验收报告

- **初测日期**：2026-12-28（RC.2 · commit `8f69823`）
- **复测日期**：2026-12-29（RC.2.1 · commit `0ee267c` → `b761153`）
- **隔离副本路径**：RC.2 `d:\Project\_rc2_clean_verify` / RC.2.1 `d:\Project\_rc2_1_clean_verify`（均为全新 `git clone`，零复用原目录 `node_modules`/`.next`/`dist`/`.env`/DB/卷）
- **Compose 项目名**：RC.2 `openforum_rc2_clean` / RC.2.1 `openforum_rc2_1`
- **独立端口映射**：
  - RC.2：PG `15434` / Redis `16381` / Meilisearch `17702` / Mailpit `11027/18027` / Web `13000` / Updater `19102`
  - RC.2.1：PG `15435` / Redis `16382` / Meilisearch `17703` / Mailpit `11028/18028` / Web `13001` / Updater `19103`
- **原开发环境保护**：全程零触碰原 `openforum-*` 容器、卷与端口（`5434/6381/7702/1027/8027/3000/9102`）。

---

## 一、冻结安装与 3 目标 Linux Docker 镜像构建（含 RC.2.1 瘦身对比）

| 指标 | RC.2（`8f69823`） | RC.2.1（`b761153`） | 变化/说明 |
| --- | --- | --- | --- |
| `compose config --quiet` | exit `0` | exit `0` | 全部服务与 profile 校验通过 |
| `pnpm install --frozen-lockfile` | exit `0`（`14.4s`） | exit `0` | 568 包，`Lockfile is up to date` |
| `web` 镜像 | `466MB` | `466MB` | Next.js standalone，非 root（`openforum` uid 1001），`cap_drop: ALL` |
| `worker` 镜像 | `1.47GB` | **`1.17GB`** | **裁剪 300MB**（新增 `prod-deps` 阶段去除 `devDependencies`，内置 `contracts/settings.json` 与 `src/cli/*` ESM 产物） |
| `updater` 镜像 | `1.47GB` | **`1.17GB`** | **裁剪 300MB**（新增 `prod-deps` 阶段去除 `devDependencies`） |

---

## 二、7 容器健康检查、隔离安全、迁移与幂等 Seed（RC.2.1 复测）

| 检查项 | 命令/端点 | 结果 | 实测摘要 |
| --- | --- | --- | --- |
| 空库迁移 | `pnpm db:migrate` | exit `0` | `applied: 3, skipped: 0, total: 3` + `ops/db/roles.sql` |
| 双次 Seed 幂等 | `pnpm db:seed` × 2 | exit `0` | 首次 `categories:5, badges:5, systemWallet:1, levelRules:10, taskDefinitions:6, settings:16, legalDocuments:14`；第二次全 `0` |
| **7 容器全部 healthy** | `docker compose ps` | **7/7 `Up (healthy)`** | 含新增 `worker` 心跳文件探针（`RC2-OPS-05`），此前强密钥校验未满足时 `worker` 立即报 unhealthy 并 fail-closed |
| 弱密钥 fail-closed | <32 字节 `UPDATER_INTERNAL_SECRET` / `APP_ENCRYPTION_KEY` | exit `1`（预期） | Worker 与 CLI 均明确拒绝，修正为 64 位 hex（32 字节）后全部 `healthy` |
| Web 无 Docker Socket | `docker exec ... [ -e /var/run/docker.sock ]` | `OK` | 零 Docker Socket 挂载 |
| `healthz` / `readyz` | `/api/healthz` & `/api/readyz` | `200` | `database: ok`, `redis: ok` |
| 内网 `web→updater` | `http://updater:9100/internal/healthz` | `200` | `mode:"disabled", stage:"idle", maintenanceMode:false`，7 项缺失能力显式列出 |
| **宿主机 `site:claim`（显示名+隔离端口）** | `BOOTSTRAP_FROM="OpenForum <noreply@example.invalid>" MAILPIT_SMTP_PORT=11028 pnpm site:claim` | exit `0` | **`RC2-OPS-01` & `RC2-OPS-02` 验证通过**，Mailpit 实收 `认领站点管理权限` |
| **容器内直接运行 `reconcile.js`** | `docker exec openforum_rc2_1-worker-1 node dist/worker/src/cli/reconcile.js --no-freeze` | exit `0` | **`RC2-OPS-03` 验证通过**（空库与完整业务态双次均 `ok:true`；业务态核验 `accountsChecked:4, usersChecked:4, issues:[]`） |
| **`web` 日志弃用告警检查** | `docker logs openforum_rc2_1-web-1 \| grep DeprecationWarning` | **`0` 条** | **`RC2-OPS-06` 验证通过**（单 `PoolClient` 并发 `Promise.all` 已清零） |

---

## 三、重启持久化、搜索重建、加密备份恢复与对账保护（RC.2 实测）

| 演练项 | 实测结果 | 退出码 |
| --- | --- | --- |
| 全容器重启持久化 | `restart postgres redis meilisearch web worker` 后：`healthz=200`、`readyz=200`、`/t/1=200`、`/api/uploads/1=200`（`68 B`, `image/webp`） | `0` |
| 搜索原子重建 | `src/cli/reindex.ts`：`{"ok":true,"indexName":"topics","indexedCount":1,"swapped":true,"durationMs":806}` | `0` |
| AES-256-GCM 加密备份 | `ops/backup/backup.ts --mode logical_pg --uploads /data/uploads`：`tableCount:86, uploadsFileCount:5, encrypted:true, durationMs:887ms`，产出 `manifest.json` 与 `SHA256SUMS` | `0` |
| 隔离 schema + 附件恢复 | `ops/restore/restore.ts --target-schema rc2_restored --target-uploads-dir /data/restored_uploads`：`checksumVerified:true`、**86/86 表行数完全匹配**、**5/5 附件 SHA-256 完全匹配**；RPO `36s`（目标 900s）、RTO `1.941s`（目标 7200s） | `0` |
| 恢复防覆盖主库护栏 | `--target-schema public` 在 `openforum` 主库执行被明确拒绝 | `1`（预期） |
| 墓碑重放预检 | `src/cli/replay-deletions.ts --dry-run`：`{"ok":true,"dryRun":true,"checked":4,"matched":0,"replayedCount":0}` | `0` |
| 恢复后发奖快照冻结保护 | `reconcile.ts --auto-freeze --snapshot-at 2026-01-01... --external-issued-at 2026-01-02...`：`frozenTriggered:true, frozenGiveaways:true, code:"SNAPSHOT_OLDER_THAN_EXTERNAL_ISSUE"` | `1`（预期） |

---

## 四、运维优化项闭环状态（`RC2-OPS-01..06`）

| 编号 | 问题摘要 | RC.2.1 状态 | 验证证据 |
| --- | --- | --- | --- |
| `RC2-OPS-01` | `parseBootstrapSmtpConfig` 二次包装 RFC 5322 显示名 | **已修复并实测** | 单测 `rc2-fixes.test.ts` + 宿主机 `site:claim` 实投 |
| `RC2-OPS-02` | `isDevMailpitTarget` 硬编码仅放行 1025/1027 | **已修复并实测** | 单测 + 宿主机 `MAILPIT_SMTP_PORT=11028` 实投（生产仍严禁明文） |
| `RC2-OPS-03` | `reconcile.ts` 依赖未完整打入 `worker` 镜像 | **已修复并实测** | `worker` 容器内直接执行 `node dist/worker/src/cli/reconcile.js --no-freeze` exit `0` |
| `RC2-OPS-04` | `worker`/`updater` 镜像体积偏大（1.47GB） | **已修复并实测** | 新增 `prod-deps` 阶段，均降至 **`1.17GB`**（各减 300MB） |
| `RC2-OPS-05` | `worker` 缺容器 `healthcheck` | **已修复并实测** | 新增心跳文件探针，7/7 容器全部 `healthy` |
| `RC2-OPS-06` | `pg` 单 `PoolClient` 并发 `query` 弃用告警 | **已修复并实测** | `guard.ts`/`comments.ts`/`wallet/service.ts` 改顺序 `await`，`web` 日志实测 **`0`** 条告警 |
