# 部署、初始化与受控升级回滚手册

## 1. 标准拓扑与隔离端口

| 服务 | 绑定地址 | 说明 |
| --- | --- | --- |
| `web` | `127.0.0.1:3000` | Next.js 生产服务，无 Docker socket |
| `worker` | 无公网端口 | 异步任务、发信、抽奖调度、榜单刷新、对账 |
| `postgres` | `127.0.0.1:5434` | PostgreSQL 16，分离 migrator / app / cleaner 角色 |
| `redis` | `127.0.0.1:6381` | 限流、缓存、短期状态 |
| `meilisearch` | `127.0.0.1:7702` | 全文检索（可降级到 PG） |
| `mailpit` | `127.0.0.1:1027` / `8027` | 仅 `dev` profile 隔离收件箱 |
| `updater` | `127.0.0.1:9102` | 仅 `updater` profile，隔离内网 `updater_net` |

## 2. 首次部署与管理员初始化

1. 复制 `.env.example` 为 `.env`（严禁提交 `.env`），填入强随机密钥：
   - `APP_ENCRYPTION_KEY`（32 字节 hex）
   - `SESSION_PEPPER`、`CSRF_SECRET`
   - `POSTGRES_PASSWORD`、`OPENFORUM_MIGRATOR_PASSWORD`、`OPENFORUM_APP_PASSWORD`、`OPENFORUM_CLEANER_PASSWORD`
   - `MEILISEARCH_MASTER_KEY`
2. 启动基础依赖：`docker compose --profile dev up -d postgres redis meilisearch mailpit`
3. 执行数据库迁移与幂等种子：
   ```sh
   pnpm install --frozen-lockfile
   pnpm db:migrate
   pnpm db:seed
   ```
   > 严禁在已有生产数据的库上用 `db:seed` 做重置操作。
4. 引导认领所有者账号：
   - 确保 `BOOTSTRAP_SMTP_URL` 可达。
   - 运行 `pnpm site:claim`，通过邮件验证完成所有者认领与二步验证（MFA）绑定。
   - 认领完成后立即停用/清空 `BOOTSTRAP_SMTP_URL` 等引导凭据，改为后台配置正式 SMTP。
5. 启动应用与 Worker：`pnpm build && pnpm start` 与 `pnpm worker:build && pnpm worker:start`。

## 3. 健康检查与告警阈值

- `GET /api/healthz`：仅校验进程存活（用于容器 liveness）。
- `GET /api/readyz`：内网检测 PG 连通性与迁移版本（用于 readiness）。
- 建议告警阈值：
  - 5 分钟内 5xx > 1%
  - P95 读延迟 > 800 ms 持续 10 分钟
  - 后台队列最老任务 > 5 分钟
  - 最近成功备份 > 26 小时
  - 磁盘使用率 > 80%
  - 连续第三方身份供应商失败
  - 开奖延迟 > 5 分钟、同场多次 committed 抽取、同奖品多个有效持有人、XP 账实不符或拦截策略加载失败

## 4. 受控在线升级与回滚流程

### 前置条件
- 所有者身份 + 近期二步验证（reauth）。
- 核对目标发布清单含 `version`、`minimumFrom`、`sequence`、`issuedAt`、`expiresAt`、`imageDigest`、`migrationMode`、`workerCompatible`、`keyId`、`notes`。
- 离线 Ed25519 签名必须通过可信公钥列表验签；仓库不在 `ALLOWED_IMAGE_REPO` 白名单、已过期、防降级 `sequence` 回退、包含不可逆 DDL 或 worker 不兼容一律拒绝。

### 执行步骤
1. 打开 `/admin/upgrade`（或 `POST /api/admin/upgrade/check`），确认预检通过且磁盘余量满足「预计需求 + 30%」。
2. 点击「应用升级」（`POST /api/admin/upgrade/apply`，填写原因与幂等键）。
3. 升级状态机按序推进：
   `idle → checking → backing_up → migrating → switching → verifying → succeeded`
   - 通过 `GET /api/admin/upgrade/stream?jobId=...`（SSE，支持 `Last-Event-ID` 断点续传）观察进度。
   - 维护窗口期间非运维/探针请求返回 `503` 与 `Retry-After: 15`。
   - 候选实例必须在 60 秒内连续 3 次通过 readiness 与关键路径抽验方可切流。
4. 失败处理：
   - 候选探针失败时自动回退至上一个已验证兼容的 `imageDigest`，状态置为 `rolled_back`。
   - 若旧版亦无法恢复健康或数据库已不兼容，系统停留在 `maintenance` 状态（返回 503），禁止自动强切流量，需按 `backup-and-restore.md` 人工独立恢复。
5. 手动回滚：在 `/admin/upgrade` 选择历史已验证且兼容的版本执行 `POST /api/admin/upgrade/rollback`。

## 5. 换域流程

1. 提前配置新域名 DNS/TLS、`APP_URL` 白名单、OAuth 回调与 SMTP 发信链接，在预发布验证。
2. 维护窗口修改 `APP_URL`，撤销旧会话与未完成认证挑战。
3. 更新 canonical、sitemap、manifest 并清理缓存；旧域仅对公开 GET 做安全重定向并保留撤回窗口。
