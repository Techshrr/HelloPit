# OpenForum v1.2 RC.4 · 第三方服务配置与联调状态（脱敏）

- **测试站点域名**：`https://www.hellopit.com`
- **核实依据**：仓库源码（`src/modules/identity/{google,github,onetap}.ts`、`src/modules/moderation/turnstile.ts`、`src/modules/mail/smtp.ts`、`src/modules/media/storage.ts`、`updater/server.ts`、`compose.yaml`）
- **状态口径**：未提供真实凭据的外部服务统一保持关闭或 `PENDING`，**未使用任何模拟数据冒充真实第三方联调成功**。

---

## 一、服务状态总览

| 服务 | 当前状态 | 说明 |
| --- | --- | --- |
| **Google OAuth 登录/注册** | `PENDING`（未启用） | 凭据环境变量留空，代码与路由就绪 |
| **Google One Tap 一键登录** | `PENDING`（未启用） | 依赖 Google Client ID，凭据留空 |
| **GitHub OAuth 登录/注册** | `PENDING`（未启用） | 凭据环境变量留空，代码与路由就绪 |
| **Cloudflare Turnstile** | `PENDING`（未启用） | 凭据环境变量留空，未配置时转人工审核队列不崩溃 |
| **正式 SMTP 邮件服务** | `PENDING`（测试态走本机 Mailpit） | RC.4.1 已显式区分 `real_smtp` / `local_mailpit` / `unconfigured`；`staging`/`production` 默认关闭对普通访客的 Mailpit 自助注册/找回承诺（受控自测须显式 `ALLOW_MAILPIT_SELF_SERVICE=1`），正式外部发信待提供凭据 |
| **异机加密备份目标** | `PENDING`（仅本地加密留存） | `remoteOffsite.status="pending_unconfigured"`，禁止把本机不同目录冒充异机备份；待提供授权 `s3://` 或 `rclone:` 远程目标 |
| **Cloudflare R2（私有桶 S3）** | `PENDING`（当前用本地持久化卷） | 当前 `STORAGE_DRIVER=local` + Docker 持久化卷 `/data/uploads`；迁移至 R2 待提供凭据 |
| **Meilisearch 全文检索** | **已部署本地隔离实例（HEALTHY）** | 已部署 `getmeili/meilisearch:v1.60.2`（`MEILI_ENV=production` + 强主密钥），Worker 自动同步与重建索引已实测通过；正式公开运营前建议拆分最小权限 `SEARCH_KEY`/`INDEX_KEY` |
| **受控在线升级器（Updater）** | `DISABLED`（安全拒升） | 容器已部署运行且内网 `updater_net` 隔离，无 `docker.sock`；因未配置授权镜像仓库与签名公钥，保持 `UPDATER_EXECUTION_MODE=disabled` |
| **持续 WAL 归档（15 分钟 RPO）** | `PENDING`（当前无 WAL） | 当前仅执行每 6 小时逻辑加密备份（`guaranteedRpoSeconds=21600s`），不宣称达成 15 分钟持续 RPO |

---

## 二、经源码核实的精确回调路径与配置要求（`www.hellopit.com`）

### 1. Google OAuth 与 Google One Tap
- **源码依据**：`src/modules/identity/google.ts`、`src/modules/identity/onetap.ts`、`src/app/api/auth/oauth/[provider]/callback/route.ts`、`src/app/api/auth/google/{challenge,onetap}/route.ts`
- **Google Authorized JavaScript Origins（One Tap）**：
  ```text
  https://www.hellopit.com
  ```
- **Google Authorized Redirect URI**：
  ```text
  https://www.hellopit.com/api/auth/oauth/google/callback
  ```
- **申请 Scope**：`openid email profile`
- **One Tap 服务端端点**：`/api/auth/google/challenge`、`/api/auth/google/onetap`（JWKS 验签 `RS256`，校验 `iss`/`aud`/`azp`/`nonce`/`exp`/`iat`）
- **需提供的环境变量**：
  - `GOOGLE_CLIENT_ID`
  - `GOOGLE_CLIENT_SECRET`
  - （可选）`GOOGLE_TRUSTED_HD`（受信 Google Workspace 域名，逗号分隔）

### 2. GitHub OAuth
- **源码依据**：`src/modules/identity/github.ts`、`src/app/api/auth/oauth/[provider]/callback/route.ts`
- **GitHub Authorization Callback URL**：
  ```text
  https://www.hellopit.com/api/auth/oauth/github/callback
  ```
- **申请 Scope**：`read:user user:email`
- **行为要点**：始终分页拉取 `/user/emails` 校验 `primary && verified` 邮箱；严禁按同邮箱自动合并账号；老号豁免仅在 `registration.mode=hybrid` 且开启开关时生效。
- **需提供的环境变量**：
  - `GITHUB_CLIENT_ID`
  - `GITHUB_CLIENT_SECRET`

### 3. Cloudflare Turnstile
- **源码依据**：`src/modules/moderation/turnstile.ts`
- **Turnstile Hostname**：
  ```text
  www.hellopit.com
  ```
- **服务端校验地址**：`https://challenges.cloudflare.com/turnstile/v0/siteverify`（严格核验 `success`、`hostname`、`action`）
- **需提供的环境变量**：
  - `TURNSTILE_SITE_KEY`
  - `TURNSTILE_SECRET_KEY`

### 4. 正式 SMTP 邮件服务
- **源码依据**：`src/modules/mail/smtp.ts`、`src/cli/claim.ts`
- **安全约束**：
  - `production` 环境**严禁明文 SMTP**，仅允许 `smtps://...:465`（implicit TLS）或 `smtp://...:587`（STARTTLS）；
  - `production` 环境**必须配置 `SMTP_ALLOWED_HOSTS` 白名单**，且连接前执行 DNS 解析核验，拦截私网/回环/云元数据地址（防 SSRF）；
  - 需为发信域配置 **SPF / DKIM / DMARC** DNS 记录（注：当前公开 DNS 查得 `hellopit.com` 存在 MX 记录 `mail.idcli.com`，配置前请确认发信域归属与授权）。
- **需提供的环境变量**：
  - `BOOTSTRAP_SMTP_URL`（示例格式：`smtps://<user>:<pass>@smtp.<provider>:465` 或 `smtp://<user>:<pass>@smtp.<provider>:587`）
  - `BOOTSTRAP_FROM`（示例格式：`OpenForum <noreply@hellopit.com>`）
  - `SMTP_ALLOWED_HOSTS`（逗号分隔主机名，例如 `smtp.<provider>`）
- 启用后也可在管理后台 `/admin/smtp` 录入加密配置并发送测试邮件。

### 5. Cloudflare R2（S3 兼容私有桶）
- **源码依据**：`src/modules/media/storage.ts`
- **Bucket 安全要求**：必须创建**私有 Bucket**，关闭公共访问 URL，不设置 `public-read` ACL；API Token 仅授予目标桶的 `Object Read & Write` 权限；所有公开品牌图与权限校验后的附件均经 `/api/uploads/{id}` 输出。
- **需提供的环境变量**：
  - `STORAGE_DRIVER=s3`
  - `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`
  - `S3_REGION=auto`
  - `S3_BUCKET=<private-staging-or-prod-bucket>`
  - `S3_ACCESS_KEY_ID`
  - `S3_SECRET_ACCESS_KEY`
- （注：自定义 `S3_ENDPOINT` 时适配器默认启用 `forcePathStyle: true`。）

### 6. Meilisearch（已部署）
- 当前已在测试服务器容器内以 `MEILI_ENV=production` 与独立强随机 `MEILISEARCH_MASTER_KEY` 部署运行，仅绑定 `127.0.0.1:7702`。
- 正式公开运营前建议通过 Meilisearch Keys API 拆分最小权限密钥并填入：
  - `MEILISEARCH_SEARCH_KEY`
  - `MEILISEARCH_INDEX_KEY`

### 7. 受控在线升级器（Updater）
- 当前以 `UPDATER_EXECUTION_MODE=disabled` 运行于隔离内网 `updater_net`，Web 容器**未挂载** `/var/run/docker.sock`。
- 启用前需提供：
  - `ALLOWED_IMAGE_REPO`（授权镜像仓库白名单，逗号分隔）
  - `RELEASE_MANIFEST_URL`（签名发布清单地址）
  - `RELEASE_PUBLIC_KEY`（Ed25519 验签公钥）
  - `RELEASE_PUBLIC_KEY_ID`（密钥标识）

---

## 三、待用户提供的外部凭据与运营签署清单

1. **真实运营主体信息**（用于填写服务器 `/opt/hellopit-docker/legal/operator.json`，**不提交公共 Git**；缺项将阻断 `site.public=true`）。
2. **正式站长邮箱**（如需替换为本人邮箱并亲自完成 MFA 绑定与恢复码离线保管）。
3. **正式 SMTP 服务凭据**及发信域名 SPF/DKIM/DMARC 授权。
4. （可选）**Google OAuth / One Tap** 测试应用 `Client ID` 与 `Client Secret`。
5. （可选）**GitHub OAuth** 测试应用 `Client ID` 与 `Client Secret`。
6. （可选）**Cloudflare Turnstile** `Site Key` 与 `Secret Key`。
7. （可选）**Cloudflare R2** 私有 Bucket 信息与最小权限 API Token。
8. （可选）**授权容器镜像仓库与 Ed25519 签名公钥**（仅当需要启用在线自动升级时提供）。
