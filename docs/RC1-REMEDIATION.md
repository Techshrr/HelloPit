# OpenForum v1.2 RC.1 缺陷整改闭环记录（Remediation）

- **整改分支**：`fix/rc1-integration`（基线 `d6b15746c0d38bec636dc7ee09631588b2e53417`，未合并 `main`、未推送远端）
- **整改范围**：独立审计 [RC1-FINDINGS.md](file:///d:/Project/www.hellopit.com/docs/RC1-FINDINGS.md) 全部 **26 条缺陷（11 P0 / 11 P1 / 4 P2）**
- **模型约束**：全程仅使用 Gemini 系列模型，Claude 模型零启用。

---

## 一、26 条缺陷逐条整改对照表

| 编号 | 级别 | 修复概要与关键文件 | 本地回归状态 |
| --- | :---: | --- | :---: |
| `RC1-F001` | **P0** | 重构 `src/worker/jobs/{event-map,index,mail,search,growth,checkin,giveaway,privacy,cleanup,scheduled,notifications,types}.ts` 与 `src/worker/{main,outbox}.ts`：覆盖 **36 个实发 + 16 个预留 = 52 事件映射**；彻底删除空 handler；未处理事件禁静默标 `done`（强制入 `retry`→`dead`）；挂载 `mail_jobs`/抽奖开奖递补催领/隐私导出擦除/清理调度循环；纯 ESM 构建 `dist/worker/src/worker/main.js` | PASS（独立 Worker 进程 E2E 实测通过） |
| `RC1-F002` | **P0** | `updater/state-machine.ts` 强制校验 7 项必备真实执行能力（缺任一即 `CAPABILITY_MISSING` 拒执行，禁空 hook 假成功）；新增零任意命令的 `updater/executors.ts`（`disabled`/`managed_process`/`managed_local_containers`）；`updater/server.ts` 装配真实 hooks 并新增 `GET /internal/healthz`；`src/modules/releases/service.ts` 写回 `releases.backup_ref`；`UpgradeView.tsx` 补齐能力/维护态警告与带 `Last-Event-ID` 的 fetch SSE 重连；纯 ESM 构建 `dist/updater/updater/server.js` | PASS（独立 Updater 进程 E2E 9/9 通过） |
| `RC1-F003` | **P0** | `Dockerfile` 修正 `worker` 入口为 `dist/worker/src/worker/main.js` 并复制 `mail`/`legal`/`assets`/`public`，在 `web` 阶段补充 `mail`/`legal` 与 `UPLOAD_DIR`/`BACKUP_DIR`，新增独立 `updater` 构建运行阶段（`UPDATER_HOST=0.0.0.0`, `EXPOSE 9100`）；`compose.yaml` 指向 `target: updater` 并互通 `updater_net`（`web` 零 Docker Socket）；`src/proxy.ts` 实时联动读取 `UPDATER_MAINTENANCE_FILE` 返回 503 + `Retry-After: 15` | 待 RC.2 干净 Docker 实测确认 |
| `RC1-F004` | **P0** | `src/modules/community/{guard,topics,comments}.ts` 与 `/api/topics`、`/api/topics/[id]/comments` 统一接入：强制条款重签检查 → 分区禁言 `assertNotMutedInCategory` → 新人沙盒限频 `assertPostingRateLimit` → 编辑遥测 `sanitizeEditorSignals` + `verifyReadToken` → `scoreContentRiskV1` + `persistRiskSignal`（按分决定 `published`/`demoted`/`pending_review` 并建案件） | PASS |
| `RC1-F005` | **P0** | 新增 `src/ui/auth/TurnstileWidget.tsx` 与 `src/modules/identity/turnstile-guard.ts`；在 `register`/`login`/`complete-signup`/`password/forgot` 4 组前后端页面与 API 以及发帖/回帖主链强制调用 `verifyTurnstileToken`（`rejected` 阻断，超时/缺密钥 `manual_queue` 降级） | PASS（真实外部核验 `PENDING_REAL_CREDENTIALS`） |
| `RC1-F006` | **P0** | `src/modules/privacy/erasure.ts` `requestAccountDeletion` 事务内强制入队 `closure` 邮件（含 `token: cancelToken`）；`src/app/settings/privacy/confirm/page.tsx` 允许匿名访问撤销卡片；`PrivacyConfirmClient.tsx` 自动解析 `location.hash` 的 `#token=` 并填入表单 | PASS（待 RC.2 浏览器端到端再核） |
| `RC1-F007` | **P0** | 补齐 22 封缺失邮件触发：`closure`、`export_ready`、`legal_update`、`invite_penalty_warning`（`invite-review.ts`）、`system_upgrade_report`（`releases/service.ts`）、`moderation_notice`、`appeal_result`、`moderator_invite`、`moderator_scope_changed`、`notification_{reply,mention,accepted,featured,subscribed}`、`task_ready`、`giveaway_review`、`giveaway_cancelled`、`award_delivery`、`topic_request_result`、`entry_status`、`topic_permission`（均经 `enqueueDomainMailJob` / `enqueueMailJob` 与偏好检查）；补齐 `digest` 每日汇总调度 | PASS |
| `RC1-F008` | **P0** | `src/modules/giveaways/{service,participation,comment-entry-hook}.ts` 事务内强制直读已发布 `settings.features`：`features.giveaways !== true` 一律 403 拒绝（保护默认关闭与灾备对账冻结）；非官方活动额外强制校验 `features.memberGiveaways === true` | PASS |
| `RC1-F009` | **P0** | 导出 `src/modules/admin/integrations.ts` `resolveEffectiveSmtpConfig()`；`updateIntegrationConfig` 将非 SMTP 开关同步至 `settings.features` 单一事实源；`oauth/[provider]`、`google/challenge`、`google/onetap` 路由强制校验 `features.{google,github,oneTap}`；Worker `src/worker/jobs/mail.ts` 热读 DB 加密 SMTP 配置并在 `settings.published` 时失效缓存 | PASS |
| `RC1-F010` | **P0** | `src/modules/site/{repository,service}.ts` 在发布/回退 `site.public=true` 前强制校验 `validateLegalPublicationReadiness`；新增 `src/app/api/legal/pending/route.ts` 与 `src/ui/legal/MandatoryConsentModal.tsx` 挂载至 `AppFrame.tsx`；发帖/回帖前置调用 `getPendingMandatoryConsents` 拦写入 | PASS |
| `RC1-F011` | **P0** | `topics.ts`/`comments.ts`/`wallet/service.ts` 补齐 `recordTaskEvent`（`first_topic`/`save_today`/`useful_answers`）、讨论站内通知（`reply`/`mention`/`accepted`/`featured`/`subscribed`/`award`）与延时 24h 成长成熟事件及有条件 `reverseXpEntry` 冲正（零重复加分） | PASS |
| `RC1-F012` | **P1** | `src/app/api/account/jobs/[id]/download/route.ts` 改为 `POST`（强制 `requireRecentElevation: true` + `assertWriteRequestSecurity`）；`PrivacyConfirmClient.tsx` 改用 `fetch POST` 带 `X-CSRF-Token` 触发 Blob 下载 | PASS |
| `RC1-F013` | **P1** | `account/jobs/[id]/cancel` 补 `requireRecentElevation: true`；`admin/links/reports` 收紧为 `site:settings`（管理员/所有者）；`api/uploads` 限制 `purpose==="brand"` 仅 `admin`/`owner`；`createPersonalInvite` 强制调用 `hasActiveInviteFreeze` | PASS |
| `RC1-F014` | **P1** | `src/modules/media/service.ts` 将主题与评论公开可见判断纳入 `status === "locked"`，修复锁帖配图 404 | PASS |
| `RC1-F015` | **P1** | `SiteHeader.tsx` 补「退出登录」按钮；`AppFrame.tsx` 挂载 `CookieConsentBanner` 与 `MandatoryConsentModal`；`TopicDetailClient.tsx` 补「举报」按钮与对话框；`GiveawayDetailClient.tsx` 补草稿编辑与数字码上传 UI；`/me/giveaways` 待领奖直链 `/claim`；`/me/posts` 补主题申请列表与撤销；`SiteFooter.tsx` 挂 `/ruling` | PASS（待 RC.2 浏览器再核） |
| `RC1-F016` | **P1** | `src/app/layout.tsx` 注入 `brand.{theme,accent,fontSize,width,iconId,ogId}` 与 `site.locale`；`privacy`/`erasure`/`export` 及新增 `src/modules/community/runtime-settings.ts` 将 `community`/`moderation`/`giveaways`/`moderators`/`topicAuthor` 统一改为优先读 `getEffectiveSection(...)` | PASS |
| `RC1-F017` | **P1** | `src/modules/mail/queue.ts` 遇 `permanent_5xx` 硬退信自动写入 `suppressions` 表（`ON CONFLICT DO NOTHING`） | PASS |
| `RC1-F018` | **P1** | `compose.yaml` 移除固定项目名/容器名/绝对卷名，全部端口改环境变量可覆盖（支持同机 `COMPOSE_PROJECT_NAME=openforum_rc2_clean` 零冲突部署），并补齐 Web/Worker 默认 Mailpit 与上传/备份环境变量 | 待 RC.2 干净 Docker 实测确认 |
| `RC1-F019` | **P1** | `.github/workflows/ci.yml` 拆分为 `quality` / `integration` / `docker` / `e2e` 四 Job，补齐 `verify:contracts`、`worker:build`、`updater:build`、PG/Redis 服务容器迁移双 Seed、`test:integration`、3 目标 `docker build` 与 Playwright 回归（修复 `actions/setup-node@v4` 前缀） | 远端 CI 待推送授权后执行确认 |
| `RC1-F020` | **P1** | `src/modules/admin/integrations.ts` `testIntegrationConnection` 对 `meilisearch` 真实探 `/health`、对 `storage` S3 执行 `HeadBucketCommand`，其余无轻量探针服务如实返回 `configured_not_live_tested` | PASS |
| `RC1-F021` | **P1** | `src/worker/main.ts` + `src/worker/jobs/scheduled.ts` 接入 `expireOverdueScopes`、`processMaturedContributionEvents`、`runDigestMailTick`（均带 advisory lock 防并发与优雅停机清理） | PASS |
| `RC1-F022` | **P1** | `src/app/api/account/export/route.ts` 移除进程内 fire-and-forget 执行，改为仅写 `privacy_jobs(status='queued')` 与 `outbox(kind='privacy.requested')` 交由 Worker 异步执行 | PASS |
| `RC1-F023` | **P2** | 删除 `src/app/(exit)/jump/[ref]/continue/route.ts` 明文兜底 CSRF 密钥（fail-closed）；`PUT /api/preferences` 补齐双提交 CSRF（`CookieConsentBanner` 同步携带 `X-CSRF-Token`） | PASS |
| `RC1-F024` | **P2** | 移除 `src/app/settings/privacy/confirm/page.tsx` 无效 SSR `issueCsrfToken`，客户端就绪后启用提交 | PASS |
| `RC1-F025` | **P2** | 登记状态保留注明（`GET /api/legal/pending` 与 `/api/giveaways/preview-policy` 辅助接口及 `/api/readyz` 反代内网隔离清单详见运维手册） | 已记录待评审 |
| `RC1-F026` | **P2** | 对齐 `m7-ops-updater`、`m4-forum-core`、`m4-engage`、`m4-roles-giveaways`、`m5-giveaway-ops`、`rc1-worker-e2e` 测试夹具匹配新生产守卫（零放宽生产规则） | PASS |

---

## 二、RC.1 全量本地回归实测证据（全部 exit 0）

- `pnpm verify:contracts`：PASS（180 paths / 210 operations / 210 unique operationIds, 16 settings sections, 0 conflicts, 0 `z.any()`）
- `pnpm typecheck`：PASS（0 errors）
- `pnpm lint`：PASS（0 errors, 0 warnings）
- `pnpm worker:build`：PASS（193 文件，重写 165 文件 670 处 ESM 引用）
- `pnpm updater:build`：PASS（13 文件，重写 3 文件 8 处 ESM 引用）
- `pnpm test`：PASS（**22/22 files, 184/184 tests**）
- `pnpm test:integration`：PASS（**18/18 files, 100/100 tests**，含独立 Worker 进程 E2E 与独立 Updater 进程 E2E）
- `pnpm build`：PASS（Next.js 16.5.3 standalone）
- `docker compose --profile dev --profile app --profile updater config --quiet`：PASS
- PG 状态：`categories=5, badges=5, users=0, topics=0`；Mailpit 0 封；Meilisearch `[]`。

---

## 三、继续保留待外部授权/真实凭据项目
- Google OAuth、GitHub OAuth、Google One Tap、Cloudflare Turnstile、正式 SMTP（Gmail/Outlook/Apple Mail）、S3 / Cloudflare R2、授权外部镜像仓库、运营主体签署：均保持 `PENDING_REAL_CREDENTIALS` / `PENDING_OPERATOR_SIGN_OFF`（见 [provider-matrix.csv](file:///d:/Project/www.hellopit.com/qa/provider-matrix.csv)）。
- GitHub Actions 远端执行结果：待用户授权推送分支后确认。
