# OpenForum v1.2 · RC.4 Staging 部署准备指南

- **状态**：准备文档（**尚未操作真实服务器、未部署、未填写真实密钥**）
- **前置门禁**：必须待 `fix/rc22-ci-brand` 远端 GitHub Actions 4 个 Job（`quality`、`integration`、`docker`、`e2e`）全绿并获用户确认合并 `main` 后，方可启动 RC.4 真实 Staging 部署。
- **依据文件**：[compose.yaml](file:///d:/Project/www.hellopit.com/compose.yaml)、[Dockerfile](file:///d:/Project/www.hellopit.com/Dockerfile)、[.env.example](file:///d:/Project/www.hellopit.com/.env.example)、[bootstrap-ci-db.sh](file:///d:/Project/www.hellopit.com/ops/db/bootstrap-ci-db.sh)、[backup.ts](file:///d:/Project/www.hellopit.com/ops/backup/backup.ts)、[restore.ts](file:///d:/Project/www.hellopit.com/ops/restore/restore.ts)。

---

## 一、推荐测试服务器配置与资源需求

按全栈 6 个常驻容器（`postgres`、`redis`、`meilisearch`、`web`、`worker`、`updater`）+ 反向代理计算：

| 规格项 | 最低可用（轻负载功能验收） | 推荐（Staging 完整并发验收） |
| --- | --- | --- |
| CPU | 2 vCPU（x86_64 或 arm64） | **4 vCPU** |
| 内存 | 4 GB（需配 2 GB Swap 防构建 OOM） | **8 GB** |
| 系统盘 | 40 GB SSD | **80 GB NVMe SSD**（含镜像构建缓存、PG WAL、备份快照） |
| 独立数据盘/备份位置 | 与系统盘分离，或异地对象存储 | 独立挂载或直传异地私有桶（R2/S3） |
| 带宽 | 5 Mbps 公网出站 | 20+ Mbps（支持首屏静态资源与图片加载） |

**容器常驻内存参考预估**（稳态，非构建峰值）：
- `postgres:16-alpine`：512 MB – 1.5 GB（Staging 建议 `shared_buffers=256MB`）
- `redis:7-alpine`：64 MB – 256 MB（启用 AOF）
- `getmeili/meilisearch:v1.60.2`：256 MB – 1 GB
- `openforum-web`（镜像 `466MB`）：256 MB – 512 MB
- `openforum-worker`（镜像 `1.17GB`）：192 MB – 384 MB
- `openforum-updater`（镜像 `1.17GB`）：96 MB – 192 MB
- **提示**：若在 Staging 机本地执行 `docker build`，建议 ≥ 8 GB 内存或使用 CI/Registry 预构建镜像拉取。

---

## 二、Debian / Ubuntu 部署兼容性与前置环境

| 操作系统 | 支持状态 | 最低依赖 |
| --- | --- | --- |
| **Ubuntu 24.04 LTS（推荐）** | 完全兼容 | 内核 ≥ 6.8，Docker Engine ≥ 26，Compose Plugin v2.27+ |
| **Debian 12 (Bookworm)** | 完全兼容 | 内核 ≥ 6.1，Docker Engine ≥ 26，Compose Plugin v2.27+ |
| Ubuntu 22.04 LTS | 兼容 | 建议通过 Docker 官方 apt 源安装最新 Engine + Compose v2 |

前置基线检查：
1. 安装 `docker-ce`、`docker-compose-plugin`、`git`、`curl`、`openssl`、`ufw`（或 nftables）、`caddy` / `nginx`。
2. 防火墙**仅开放** `22/tcp`（建议限定来源 IP + SSH 密钥登录）、`80/tcp`、`443/tcp`。
3. **严禁**将 `5432`、`6379`、`7700`、`1025`、`8025`、`9100`、`3000` 暴露到 `0.0.0.0` 公网；仓库 [compose.yaml](file:///d:/Project/www.hellopit.com/compose.yaml) 已默认全部绑定 `127.0.0.1`。
4. 系统时钟同步（`chrony` / `systemd-timesyncd`），避免 TOTP、会话过期、抽奖开奖时间偏差。

---

## 三、Docker Compose 完整部署流程

1. **创建独立部署目录与隔离用户**（例如 `/srv/openforum-staging`），切勿混入生产目录。
2. **拉取已通过 CI 验收的发布代码**（合并到 `main` 后的确切 commit SHA 或 tag）。
3. **生成受保护的 `.env` 文件**（权限 `chmod 600 .env`，严禁提交至 Git）：
   - 由 `.env.example` 复制并填充真实随机密钥：
     ```bash
     openssl rand -hex 32   # 分别生成 APP_ENCRYPTION_KEY / SESSION_PEPPER / CSRF_SECRET / BACKUP_ENCRYPTION_KEY / UPDATER_INTERNAL_SECRET
     openssl rand -hex 24   # 分别生成 POSTGRES_PASSWORD / OPENFORUM_MIGRATOR_PASSWORD / OPENFORUM_APP_PASSWORD / OPENFORUM_CLEANER_PASSWORD / MEILISEARCH_MASTER_KEY
     ```
   - Staging 建议设置：`APP_ENV=staging`、`MEILI_ENV=production`、`APP_URL=https://staging.<your-domain>`、`TRUSTED_PROXIES=127.0.0.1,::1`（如反代在独立容器或内网网段，填入精确反代 IP）。
   - **重要**：**不要启用** `--profile dev` 的 `mailpit` 对外暴露；Staging 应使用隔离的测试 SMTP 或受限仅内网访问的 Mailpit。
4. **启动基础服务并验证三角色**：
   ```bash
   docker compose -p openforum-staging up -d postgres redis meilisearch
   ```
5. **构建并启动应用与升级器（如需验证升级器）**：
   ```bash
   docker compose -p openforum-staging --profile app build web worker
   docker compose -p openforum-staging --profile updater build updater   # 可选
   ```
6. **执行迁移、权限核验与幂等初始化**（参见第五节）。
7. **启动 `web`、`worker`（及可选 `updater`）**：
   ```bash
   docker compose -p openforum-staging --profile app up -d web worker
   docker compose -p openforum-staging ps
   ```
8. **核验探针**：
   - `curl -fsS http://127.0.0.1:3000/api/healthz` → HTTP `200`
   - `curl -fsS http://127.0.0.1:3000/api/readyz` → HTTP `200`（`database: ok`, `redis: ok`）
   - 确认 `web` 容器**未挂载** `/var/run/docker.sock`。

---

## 四、域名与 HTTPS / TLS 反向代理配置

- **域名规划**：使用与生产严格分离的独立子域，如 `https://staging.<your-domain>`。
- **TLS 要求**：必须全站 HTTPS（TLS 1.2+），生产/预发安全 Cookie `__Host-of_session` 强制依赖 `Secure` 属性与无 `Domain` 前缀；HTTP 80 仅做 301 重定向到 HTTPS。
- **Caddy 示例（自动续期证书）**：
  ```caddy
  staging.<your-domain> {
      encode zstd gzip
      reverse_proxy 127.0.0.1:3000 {
          header_up X-Forwarded-Proto https
          header_up X-Real-IP {remote_host}
      }
      header {
          Strict-Transport-Security "max-age=31536000; includeSubDomains"
          X-Content-Type-Options "nosniff"
      }
  }
  ```
- **缓存头保护**：若前置接 CDN，确保不对 `/api/*`、`/__next/*` 动态数据及带鉴权的 `/api/uploads/[id]` 强制覆写缓存头。
  - 应用已对公开已发布品牌图输出 `Cache-Control: public, max-age=60, must-revalidate`；
  - 对草稿/归档/私人附件输出 `Cache-Control: private, no-store`。
- **Nginx 补充注意**：若使用 Nginx，必须设置 `client_max_body_size 10m;`、`proxy_set_header Host $host;`、`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`、`proxy_set_header X-Forwarded-Proto $scheme;`，并为 SSE 升级进度路径禁用缓冲（`proxy_buffering off;`）。
- **防误收录**：Staging 环境可在反代层额外返回 `X-Robots-Tag: noindex, nofollow`。

---

## 五、PostgreSQL 三角色与迁移流程

仓库严格遵循最小权限三角色模型（[init-roles.sql](file:///d:/Project/www.hellopit.com/ops/db/init-roles.sql)、[01-init-roles.sh](file:///d:/Project/www.hellopit.com/ops/db/01-init-roles.sh)、[bootstrap-ci-db.sh](file:///d:/Project/www.hellopit.com/ops/db/bootstrap-ci-db.sh)）：

| 角色 | 用途 | 权限边界 |
| --- | --- | --- |
| `openforum_migrator` | 仅用于执行 `db:migrate` 迁移 DDL | 持有架构与表变更权，**不配给 Web/Worker** |
| `openforum_app` | `web` 与 `worker` 常驻连接（`DATABASE_URL`） | 仅业务 DML；禁 `CREATE TABLE`、禁改 `_openforum_migrations`、禁改删不可变表 `audit`/`entries` |
| `openforum_cleaner` | 离线/受控清理任务（`CLEANER_DATABASE_URL`） | 最小清理权限；禁删 `audit` |

标准初始化步骤：
1. 空库首次启动 `postgres` 容器时，挂载的 `01-init-roles.sh` 自动执行角色与扩展（如 `pg_trgm`）引导。
2. 如需手工幂等核验或补齐密码，运行 `sh ops/db/bootstrap-ci-db.sh`（传入 `PG_SUPERUSER_URL` 与三角色强口令环境变量）。
3. 迁移（用 `openforum_migrator`）：`pnpm db:migrate`（可重跑确认 `applied: 0, skipped: 3`）。
4. 边界核验：`sh ops/db/bootstrap-ci-db.sh --verify-post-migrate`。
5. 幂等种子初始化：`pnpm db:seed`（首次注入 5 分类 / 5 徽章 / 10 等级 / 6 任务 / 16 设置分区 / 14 份法律模板，**不创建任何管理员或测试用户**）。

---

## 六、首次管理员初始化与法律条款上线

1. **保持 `site.public=false`**，直到完成下列全部操作。
2. **发送站长认领链接**（不回显明文令牌）：
   ```bash
   pnpm site:claim --email "<owner-email>"
   ```
   （需预先配好可用的 `BOOTSTRAP_SMTP_URL` 与 `BOOTSTRAP_FROM`）。
3. **打开认领邮件中的 `/install` 链接**：绑定 TOTP 二步验证并妥善离线保存 10 个一次性恢复码，完成唯一 `owner` 创建并锁定安装向导。
4. **签署运营主体信息**：由实际运营方填写并复核 `legal/operator.json`（仓库模板保持全 `null`，**严禁填入 CI/测试占位主体**）。
5. **发布必选法律条款**：在 `/admin/legal` 逐项审阅并发布中英文隐私政策、服务条款、社区公约等必选版本。
6. **配置品牌与基础参数**：在 `/admin/appearance` 上传正式 Logo/深色 Logo/图标/OG 图并发布；在 `/admin/settings` 配置注册模式、安全策略并按需开启 `features.giveaways`。
7. **开启公开访问**：前置条件均满足后，再于后台将 `site.public` 设为 `true`。

---

## 七、Redis、Meilisearch、Worker 与 Updater 运维要点

- **Redis**：用于限频、热点缓存与短态令牌；启用 AOF（`--appendonly yes --save 60 1`）。短时不可用时应用限频自动降级 PostgreSQL，`/api/readyz` 显示 `redis: degraded`。
- **Meilisearch**：务必设置 `MEILI_ENV=production` 与强 `MEILISEARCH_MASTER_KEY`；推荐单独签发最小权限的 `MEILISEARCH_SEARCH_KEY` 与 `MEILISEARCH_INDEX_KEY`。停服时 `/search` 自动降级 PG 检索。上线或导入后可执行 `src/cli/reindex.ts` 原子重建索引。
- **Worker**：通过独立进程消费 `mail`/`search`/`growth`/`checkin`/`giveaway`/`privacy`/`cleanup` 全部 7 类业务事件，并执行周期定时任务。Compose 已内置 `/tmp/openforum-worker-heartbeat` 心跳文件探针（90 秒超时）。
- **Updater（受控升级器）**：
  - 默认 `UPDATER_EXECUTION_MODE=disabled`（安全拒升）。
  - 仅挂载在隔离内网 `updater_net`，与 `web` 通过 ≥32 字节 `UPDATER_INTERNAL_SECRET` 通信。
  - **严禁**给 `web` 容器挂载 `/var/run/docker.sock`。
  - 正式启用前须配置 `ALLOWED_IMAGE_REPO`、`RELEASE_MANIFEST_URL`、`RELEASE_PUBLIC_KEY`、`RELEASE_PUBLIC_KEY_ID`。

---

## 八、第三方服务配置与精确回调路径

> 所有第三方凭据在 Staging 必须与未来 Production **分开申请独立应用/密钥**。

### 8.1 Google OAuth & Google One Tap
- 控制台：Google Cloud Console → APIs & Services → Credentials。
- 环境变量：`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`（及后台 `/admin/auth` 开启对应开关）。
- **精确授权重定向 URI（Authorized redirect URIs）**：
  - `https://staging.<your-domain>/api/auth/oauth/google/callback`
- **Google One Tap 授权 JavaScript 来源（Authorized JavaScript origins）**：
  - `https://staging.<your-domain>`
- 服务端对应端点：`/api/auth/google/challenge`、`/api/auth/google/onetap`。

### 8.2 GitHub OAuth
- 控制台：GitHub Developer Settings → OAuth Apps。
- 环境变量：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`。
- **精确 Authorization callback URL**：
  - `https://staging.<your-domain>/api/auth/oauth/github/callback`
- 验收重点：隐藏邮箱账号、未验证主邮箱补验、以及 `hybrid` 注册模式下 364/365 天候补豁免边界。

### 8.3 Cloudflare Turnstile
- 控制台：Cloudflare Dashboard → Turnstile。
- 环境变量：`TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY`。
- 允许域名（Hostname Management）：`staging.<your-domain>`。
- 验收重点：正常通过、过期拒验、网络异常回退至人工审核队列。

### 8.4 SMTP 邮件服务
- 环境变量：`BOOTSTRAP_SMTP_URL`（如 `smtps://<user>:<pass>@smtp.<provider>:465` 或 `smtp://...:587`）、`BOOTSTRAP_FROM`（如 `OpenForum Staging <noreply@staging.<your-domain>>`）、`SMTP_ALLOWED_HOSTS`（仅列允许出站的主机，防 SSRF）。
- DNS 必备记录：**SPF**、**DKIM**、**DMARC**（缺一极易被 Gmail/Outlook/Apple Mail 拒收或判垃圾）。
- 验收重点：41 个业务场景中关键邮件（认领、注册验证、重置密码、抽奖中奖/领奖/过期递补、注销撤销）在真实外部邮箱实收，退订 HMAC 链接有效。

### 8.5 Cloudflare R2（私有对象存储）
- 控制台：Cloudflare Dashboard → R2 → 创建**私有** Bucket（如 `openforum-staging-uploads`，**关闭公共访问 URL**）。
- 环境变量：
  - `STORAGE_DRIVER=s3`
  - `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`
  - `S3_REGION=auto`
  - `S3_BUCKET=openforum-staging-uploads`
  - `S3_ACCESS_KEY_ID=<staging-token-access-key>`
  - `S3_SECRET_ACCESS_KEY=<staging-token-secret-key>`
- API Token 权限最小化：仅限该 Staging Bucket 的 `Object Read & Write`。
- 验收重点：品牌图上传后访客经 `/api/uploads/[id]` 正常读取、草稿/私人附件返回 404、撤回/删除生效、跨重启持久化。

---

## 九、备份、恢复、升级与回滚

1. **定时加密备份**（[backup.ts](file:///d:/Project/www.hellopit.com/ops/backup/backup.ts)）：
   - 通过独立 cron/systemd timer 每日执行 AES-256-GCM 加密备份（使用 `BACKUP_ENCRYPTION_KEY`），产出 `manifest.json`、`SHA256SUMS`、加密库转储与附件归档，同步到与服务器分离的异地私有桶。
   - **禁止**把 `BACKUP_ENCRYPTION_KEY` 与备份文件放在同一位置。
2. **隔离恢复演练**（[restore.ts](file:///d:/Project/www.hellopit.com/ops/restore/restore.ts)）：
   - 每月至少演练一次恢复到**全新隔离库/schema**（内置护栏禁止直接覆盖 `public` 主库）：核验 `allTableCountsMatched: true`、附件 SHA-256 一致。
   - 恢复后立即执行 `src/cli/reconcile.ts`（含发奖水位核对：若快照早于对外发奖时间，系统将自动冻结发奖等待人工核对）。
   - 恢复后执行 `src/cli/replay-deletions.ts` 重放已完成注销用户的墓碑记录。
3. **升级与回滚**：
   - 升级前必打一次最新加密备份并记录当前镜像 tag / digest。
   - 优先使用受控 `updater` 校验签名清单、执行兼容迁移与健康检查；如候选健康检查失败，自动回退旧镜像并恢复服务。
   - 手动回滚顺序：切回上一个已验证镜像 tag → 重启 `web` / `worker` → 校验 `/api/readyz` → 核对 `outbox` 与 `mail_jobs` 无重复副作用。

---

## 十、Staging 与 Production 严格隔离规范

| 维度 | Staging 要求 | Production 要求 |
| --- | --- | --- |
| 域名 | `staging.<your-domain>`（加 `noindex`） | 正式主域 |
| 服务器/Compose 项目 | 独立实例与项目名（如 `openforum-staging`） | 独立实例与项目名 |
| PostgreSQL/Redis/Meili | 完全独立库与卷、独立三角色口令 | 完全独立 |
| 加密密钥 | 全量独立随机生成，禁复用 | 全量独立随机生成 |
| OAuth / Turnstile | 独立测试应用与域名白名单 | 独立生产应用 |
| 对象存储桶 | `openforum-staging-uploads`（私有） | 正式私有桶 |
| 邮件发信域 | 建议子域 `mail-staging.<your-domain>` | 正式发信域 |
| 备份目标 | 独立路径/前缀与独立 `BACKUP_ENCRYPTION_KEY` | 独立保留策略与多地备份 |
| 测试数据 | 仅虚构数据，**严禁导入真实生产转储** | 真实运营数据 |

---

## 十一、需你准备的账号、凭据与配置总清单

| 类别 | 项目 | 必填/可选 | 对应变量 / 文件 | 用途 |
| --- | --- | --- | --- | --- |
| 基础设施 | 测试 Linux 服务器（Debian 12 / Ubuntu 24.04） | 必填 | SSH 访问 | 运行 Staging Docker 栈 |
| 基础设施 | 独立测试域名 + DNS 解析 | 必填 | `APP_URL`、反代证书 | HTTPS 与 `__Host-` Cookie |
| 合规 | 真实运营主体信息与签署 | 公开前必填 | `legal/operator.json` | 法律门禁（缺项阻断 `site.public=true`） |
| 管理员 | 站长认领邮箱（+ 第二管理员邮箱） | 必填 | `pnpm site:claim --email` | 安装认领、MFA、双审抽奖 |
| 邮件 | 真实 SMTP 服务凭据 + SPF/DKIM/DMARC | 必填 | `BOOTSTRAP_SMTP_URL` / `BOOTSTRAP_FROM` / `SMTP_ALLOWED_HOSTS` | 验证邮件、通知与外部实收验收 |
| 存储 | Cloudflare R2 私有桶 + 最小权限 Token | 推荐（可选本地盘） | `STORAGE_DRIVER=s3` + `S3_*` | 持久化附件与异地隔离 |
| 登录 | Google OAuth Client ID/Secret（Staging） | 可选（M8-03 需验） | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google 登录与 One Tap |
| 登录 | GitHub OAuth Client ID/Secret（Staging） | 可选（M8-03 需验） | `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub 登录与老号豁免 |
| 风控 | Cloudflare Turnstile Site/Secret Key | 可选（M8-03 需验） | `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | 注册/发帖人机校验 |
| 升级器 | 私有/授权镜像仓库 + 签名公钥 | 可选（M8-03 需验） | `ALLOWED_IMAGE_REPO` / `RELEASE_MANIFEST_URL` / `RELEASE_PUBLIC_KEY` | 在线升级与回滚实演 |
| 备份 | 异地备份目标桶与独立保管的加密钥 | 推荐 | `BACKUP_ENCRYPTION_KEY` / `BACKUP_DESTINATION` | 灾备与 RPO/RTO 达标 |
