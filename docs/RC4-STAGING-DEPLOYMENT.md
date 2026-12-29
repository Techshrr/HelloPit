# OpenForum v1.2 RC.4 · 测试服务器部署记录（脱敏）

- **环境性质**：测试联调环境（Staging，**尚未授权正式公开运营**）
- **部署时间**：2026-12-29 20:50–21:05 UTC（2026-12-30 04:50–05:05 +08:00）
- **应用运行基线**：分支 `main`，Commit SHA `80b86cac531e50d3df2febdb5fcb783b9e9d1597`（`fix/rc22-ci-brand` 经 `--ff-only` 合并）
- **主分支 CI 运行**：GitHub Actions **#9** `https://github.com/Techshrr/HelloPit/actions/runs/52610861187`（**4/4 Job `success`**）
- **实际访问地址**：`https://www.hellopit.com`（后台：`https://www.hellopit.com/admin`，仅站长+MFA）

---

## 一、服务器环境与资源配置

- **操作系统**：Ubuntu 24.04.5 LTS（`noble`），内核 `7.0.0-1022-gcp x86_64`
- **规格**：2 vCPU / 7.7 GiB RAM / 2 GiB Swap（`/swapfile` `chmod 600`，`vm.swappiness=10`）/ 30 GB ext4 系统盘
- **时间同步**：`Etc/UTC`，`systemd-timesyncd` active（NTP 已同步）
- **防火墙（UFW）**：`default deny incoming` / `allow outgoing` / `deny routed`，仅放行 `22/tcp`、`80/tcp`、`443/tcp`
- **公网监听端口（`ss -tlnp`）**：仅 `22`（`sshd`）、`80`/`443`（`caddy`）；全部内部容器端口仅绑定 `127.0.0.1`
- **核心软件版本**：
  - Docker Engine `29.10.2` / Compose `v5.8.1` / Buildx `v0.39.1`（`daemon.json`：`json-file`, `max-size: 10m`, `max-file: 3`, `live-restore: true`）
  - Caddy `v2.11.9`（`systemd` enabled & active）
  - 基础包：`postgresql-client`、`fonts-noto-cjk`、`logrotate`、`ufw`、`jq`、`ca-certificates`、`gnupg`

---

## 二、部署拓扑与目录保护

- **代码部署目录**：`/opt/hellopit-docker`（Compose 项目名 `hellopit-staging`）
- **本地隔离配置**（已写入 `.git/info/exclude`，未提交 Git）：
  - `/opt/hellopit-docker/.env`（`chmod 600`）：`APP_ENV=staging`、`APP_URL=https://www.hellopit.com`、`APP_VERSION=1.2.0-rc4`、`TRUSTED_PROXIES=127.0.0.1,::1`、`STORAGE_DRIVER=local`、`MEILI_ENV=production`、`UPDATER_EXECUTION_MODE=disabled`；全部密码与密钥由 `openssl rand -hex` 独立随机生成（未复用任何默认/CI 密钥）。
  - `/opt/hellopit-docker/compose.override.yml`：针对 2C8G 调优 `shared_buffers=256MB`、各容器 `mem_limit`、`web`/`worker` `NODE_OPTIONS=--max-old-space-size=768`。
- **受保护运维区**：
  - `/etc/openforum-staging/`（`chmod 700`）：`backup.key`（`chmod 600`，与备份目录分离）、`staging-owner-credentials.txt`（`chmod 600`）、`README-PRIVATE.txt`（`chmod 600`）。
  - `/var/backups/openforum/`（`chmod 700`）：加密备份与配置加密快照存放目录。

---

## 三、运行服务与容器健康状态

全部 7 个容器均为 `Up (healthy)`；`web`/`worker`/`updater` 均未挂载 `/var/run/docker.sock`：

| 容器 | 镜像 | 绑定地址 | 内存上限 | 健康态 |
| --- | --- | --- | --- | --- |
| `hellopit-staging-web-1` | `hellopit-staging-web` | `127.0.0.1:3000->3000` | `1 GiB` | `healthy` |
| `hellopit-staging-worker-1` | `hellopit-staging-worker` | 无端口 | `768 MiB` | `healthy` |
| `hellopit-staging-updater-1` | `hellopit-staging-updater` | `127.0.0.1:9102->9100` | `384 MiB` | `healthy`（`mode=disabled`） |
| `hellopit-staging-postgres-1` | `postgres:16-alpine` | `127.0.0.1:5434->5432` | `1 GiB` | `healthy` |
| `hellopit-staging-redis-1` | `redis:7-alpine` | `127.0.0.1:6381->6379` | `256 MiB` | `healthy` |
| `hellopit-staging-meilisearch-1` | `getmeili/meilisearch:v1.60.2` | `127.0.0.1:7702->7700` | `1 GiB` | `healthy` |
| `hellopit-staging-mailpit-1` | `axllent/mailpit:v1.21.8` | `127.0.0.1:1027->1025`, `8027->8025` | `128 MiB` | `healthy` |

### 数据库初始化与权限核验
- 三非超管角色引导（`ops/db/bootstrap-ci-db.sh`）：`openforum_migrator` / `openforum_app` / `openforum_cleaner` 就绪。
- 迁移幂等（`pnpm db:migrate`）：首跑 `3 applied / 0 skipped`，二跑 `0 applied / 3 skipped`。
- 迁移后权限边界（`--verify-post-migrate`）：应用角色禁 DDL、禁篡改 `_openforum_migrations`/`audit`/`entries`，清理角色禁删 `audit`。
- 种子幂等（`pnpm db:seed`）：首跑 `categories:5, badges:5, systemWallet:1, levelRules:10, taskDefinitions:6, settings:16, legalDocuments:14`；二跑全 `0`。
- 搜索索引初始化（`pnpm reindex`）：`ok: true, indexName: topics, swapped: true`。

---

## 四、反向代理、HTTPS 证书与站长认领

- **TLS 证书（Let's Encrypt）**：
  - `www.hellopit.com`：颁发者 `Let's Encrypt (CN=YE1)`，有效期 `2026-12-29 20:03:10 GMT` – `2027-03-29 20:03:09 GMT`，Caddy 自动续期。
  - `hellopit.com`：颁发者 `Let's Encrypt (CN=YE1)`，有效期 `2026-12-29 20:03:09 GMT` – `2027-03-29 20:03:08 GMT`，301 重定向至 `https://www.hellopit.com`。
- **HTTP/安全响应头实测**：
  - `http://www.hellopit.com/` → `308` 跳转 HTTPS；`https://hellopit.com/` → `301` 跳转 `https://www.hellopit.com/`。
  - `https://www.hellopit.com/api/healthz` & `/api/readyz`：HTTP/2 `200`，含 `Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Robots-Tag: noindex, nofollow`（测试环境禁收录）。
  - `/_next/static/*`：`Cache-Control: public, max-age=31536000, immutable`；认证与动态接口：`private, no-store`。
- **站长认领与永久锁定**：
  - 经正式流程 `pnpm site:claim` → 隔离 Mailpit → `/api/install/enroll` → `/api/install/claim` 完成唯一 `owner` 创建、TOTP MFA 绑定与 10 枚一次性恢复码签发。
  - 实测完整登录 → MFA → `/admin` HTTP 200；重放 `/api/install/enroll` 与 `/api/install/claim` 均返回 `409 VERSION_CONFLICT`；测试站长凭据仅存服务器 `/etc/openforum-staging/staging-owner-credentials.txt`（`chmod 600`）。

---

## 五、部署过程发现与修复的小问题

1. `root` 执行 `caddy validate` 创建了 `root:root 0600` 的 `/var/log/caddy/hellopit-access.log` 导致重载权限拒绝 → 已 `chown -R caddy:caddy /var/log/caddy` 并改用 `sudo -u caddy caddy validate`。
2. Ubuntu 24.04 `/var/log` 目录属组为 `root:syslog 0775` 导致 `logrotate -d` 跳过 → 已在 `/etc/logrotate.d/openforum-staging` 补充 `su root syslog` 并复验通过。
3. `.env` 的 `BOOTSTRAP_FROM` 含空格及 `<>` → 运维脚本已改用安全 `grep/cut` 取值，避免 `source .env` 报错。
4. `GET /api/install/status` 返回 `404`（当前代码基线无该路由）→ 安装锁定核验改为 `/install` SSR 锁定标记及 `/api/install/{enroll,claim}` 返回 `409 VERSION_CONFLICT`。
