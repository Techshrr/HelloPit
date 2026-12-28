# 第三方服务配置与验收清单

> 生产前须由站点所有者逐项核验。所有密钥均应通过密钥管理系统或环境变量注入，严禁硬编码到代码或写入日志。

## 1. 正式 SMTP 邮件服务

- 环境变量/后台 `/admin/smtp`：配置主机、端口（推荐 465/587 TLS）、发信人地址、允许域名白名单 `SMTP_ALLOWED_HOSTS`。
- 必须使用**独立告警通道**（Webhook/短信/外部监控），避免 SMTP 故障掩盖告警。
- 验收：后台发送 `smtp_test` 测试邮件，确认 SPF/DKIM/DMARC 通过，退信/投诉进入 `suppressions`。

## 2. 第三方 OAuth（Google / GitHub）

- 默认关闭（`features.google=false`, `features.github=false`）。
- 回调地址必须与 `APP_URL` 精确匹配（HTTPS）。
- 验收：完成首次授权、同邮箱冲突提示（`IDENTITY_CONFLICT`）与取消关联保护。

## 3. Turnstile 人机校验

- 默认关闭（`features.turnstile=false`）。
- 启用时同时注入 `TURNSTILE_SITE_KEY` 与 `TURNSTILE_SECRET_KEY`。
- 故障策略：不可用时按降级矩阵收紧敏感写入口限流，严禁直接绕过鉴权。

## 4. 对象存储（S3 兼容）

- `STORAGE_DRIVER=local`（本地 `/data/uploads`）或 `STORAGE_DRIVER=s3`。
- S3 模式需启用版本控制（Versioning）与私有访问策略；实物领奖、隐私导出等敏感对象仅通过短期签名或受保护接口读取。
- 验收：上传图片、读取缩略图、验证 EXIF 清理与私有对象未授权 403/404。

## 5. Meilisearch 全文检索

- 使用独立 `MEILISEARCH_MASTER_KEY`（生产切勿与开发共用），最小权限拆分 `MEILISEARCH_SEARCH_KEY` 与 `MEILISEARCH_INDEX_KEY`。
- 验收：执行 `pnpm reindex` 完成索引构建，模拟宕机确认自动降级 PostgreSQL 搜索。

## 6. 受控升级器（Updater）

- 默认禁用，仅 `updater` profile 启用，挂载至隔离管理网 `updater_net`。
- 必填：
  - `UPDATER_INTERNAL_SECRET`：Web ↔ Updater 内网 HMAC-SHA256 共享密钥（≥ 32 字节随机值）。
  - `ALLOWED_IMAGE_REPO`：受信任镜像仓库白名单（逗号分隔）。
  - `RELEASE_PUBLIC_KEYS` 或 `RELEASE_PUBLIC_KEY`：离线 Ed25519 验签可信公钥集合（含 `keyId`）。
- 禁止事项：严禁把 `RELEASE_MANIFEST_URL` 开放为任意用户输入；严禁挂载宿主 Docker socket；严禁暴露通用 shell/exec 接口。

## 7. 抽奖与外链上线前复核

- 真实抽奖活动（`features.giveaways`、`features.memberGiveaways`、`features.physicalPrizes`）默认关闭。
- 开放前须由运营者确认主办方资质、地区年龄限制、税费说明、争议渠道与数字码/实物隐私履约配置。
- 外链拦截策略在生产前完成域名黑/白名单复核。
