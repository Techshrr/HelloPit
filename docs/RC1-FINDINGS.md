# OpenForum RC.1 全仓独立代码审计缺陷清单（Findings）

- **审计角色**：`rc1-auditor`（独立源码审计，不采信前序 PASS 报告）
- **审计基线**：Git `main` HEAD `d6b1574`（同步核查并行整改 `updater-integrator` #142 与 `worker-integrator` 进展，严格区分基线现状与并行已修复部分）
- **缺陷总计**：**26 条** — **P0 阻断级 11 条**（含 2 条对应并延伸主控已知 P0-01/P0-02，9 条为前序 PASS 掩盖的全新阻断缺陷）、**P1 重要级 11 条**、**P2 建议级 4 条**

| 级别 | 数量 | 编号范围 |
| --- | ---: | --- |
| **P0（发布阻断）** | 11 | `RC1-F001` – `RC1-F011` |
| **P1（重要功能/安全/契约/部署）** | 11 | `RC1-F012` – `RC1-F022` |
| **P2（安全加固/一致性/测试卫生）** | 4 | `RC1-F023` – `RC1-F026` |

---

## P0 阻断级缺陷（11 条）

### RC1-F001 [P0] · 基线 Worker 全为空消费者且缺失定时调度循环（关联已知 P0-01）
- **代码位置**：
  - `src/worker/jobs/index.ts:89-111`（`createDefaultJobRegistry` 全部 7 组消费者均为 `handler: async () => {}`）
  - `src/worker/outbox.ts:194-242`（`consumers.length === 0` 时循环跳过并直接 `MARK_DONE_SQL` 静默吞事件）
  - `src/worker/main.ts:20-43`（仅启动 `OutboxConsumer`，无 `mail_jobs` 轮询与任何定时任务循环）
- **与已知 P0-01 关系**：直接对应主控已知 `P0-01`，正由 `worker-integrator` 并行整改。审计核实该组已落地 `src/worker/jobs/{event-map,mail,search,growth,checkin,giveaway,privacy,cleanup}.ts`，但仍有 **3 处未闭环遗留**：① `src/worker/jobs/mail.ts:19-46` 仍只读 `BOOTSTRAP_SMTP_URL`，未读取 `/admin/smtp` 存入 `settings`/`secrets` 的配置（详见 `RC1-F009`）；② `expireOverdueScopes`、`processMaturedContributionEvents`、`digest` 每日汇总仍未接入调度器（详见 `RC1-F021`）；③ 22 封邮件模板上游从未入队 `mail_jobs`（详见 `RC1-F007`）。
- **影响**：基线状态下全站所有异步邮件、Meilisearch 索引增量同步、自动开奖、领奖超时递补、到期注销清理、孤儿附件清理均不执行且事件被静默标 `done`。
- **修复建议**：完成 `worker-integrator` 整改并补齐上述 3 项遗留与独立进程 E2E 验证。

### RC1-F002 [P0] · 基线 Updater 空 hook 假成功（关联已知 P0-02）
- **代码位置**：
  - 基线 HEAD `d6b1574` `updater/state-machine.ts:220-374`（`runCheck`/`runApply`/`runRollback` 缺少 `probeDiskSpace`/`createSnapshot`/`switchToCandidate`/`probeCandidateHealth`/`rollbackToPrevious` 时均默许 `succeeded`/`rolled_back`）
  - 基线 `updater/server.ts:319-339`（未装配任何真实执行器 hooks）
- **与已知 P0-02 关系**：直接对应主控已知 `P0-02`，`updater-integrator` 已于 #142 在进程侧整改完成（`CAPABILITY_MISSING` 拒执行、`updater/executors.ts`、`backupRef` 落库、`GET /internal/healthz`、独立进程 E2E 9/9 通过）。但**容器化构建/编排与 Web 维护态联动侧仍存在独立阻断缺陷**，单列于 `RC1-F003`。
- **修复建议**：合入 #142 整改并同步修复 `RC1-F003` 与旧测试夹具（`RC1-F026`）。

### RC1-F003 [P0] · `Dockerfile`、`compose.yaml` 与 Web 维护态联动断链，容器部署 Worker/Updater 无法启动与通信
- **代码位置**：
  - `Dockerfile:16, 37, 40`：`CMD ["node", "dist/worker/worker/main.js"]`，而 `package.json:25` 与 `tsconfig.worker.json` 实际编译输出入口为 `dist/worker/src/worker/main.js`；同时 `Dockerfile` **未执行 `pnpm updater:build`，无 `updater` 镜像阶段**
  - `compose.yaml:154-179`：`updater` 服务复用 `target: worker`（启动后会错误运行 Worker 而非 Updater），且未设 `UPDATER_HOST=0.0.0.0`（`updater/server.ts` 默认绑定 `127.0.0.1`，容器外及宿主机端口映射 `127.0.0.1:9102:9100` 均不可达）
  - `compose.yaml:106-119, 175-186`：`web` 仅接入 `app_net`，`updater` 仅接入 `updater_net (internal: true)`，且 `web` 未配置 `UPDATER_URL` 与 `UPDATER_INTERNAL_SECRET`，两容器网络彻底隔离无法通信
  - `src/proxy.ts:31` & `src/lib/env.ts:177`：`isMaintenanceMode()` 仅检查 `process.env.MAINTENANCE_MODE`，未检查 `UPDATER_MAINTENANCE_FILE` 标志文件
- **现象与影响**：① `docker compose --profile app up` 启动 `worker` 容器会立即因找不到 `dist/worker/worker/main.js` 崩溃重启循环；② `docker compose --profile updater up` 启动的是 Worker 而非 Updater，且 `web` 无法连通 `updater`；③ 升级失败落入 `maintenance`（写入维护标志文件）时，Web 代理不会同步返回 503 + `Retry-After: 15`。
- **修复建议**：
  1. 修正 `Dockerfile` `worker` 阶段入口为 `CMD ["node", "dist/worker/src/worker/main.js"]`，在 `builder` 增加 `pnpm updater:build`，新增独立 `FROM runtime-base AS updater` 阶段（`CMD ["node", "dist/updater/updater/server.js"]`，`ENV UPDATER_HOST=0.0.0.0`）；
  2. `compose.yaml` 将 `updater` 指向 `target: updater`，将 `web` 同时接入 `app_net` 与 `updater_net`（绝不给 `web` 挂载 Docker socket）并透传 `UPDATER_URL=http://updater:9100`；
  3. 明确维护态联动机制（由共享卷维护态标志文件供反向代理/Web 节点路由检测，或 Edge/Node 兼容读取）。

### RC1-F004 [P0] · 发帖与回复主链路完全未接入沙盒限频、分区禁言、四维风控评分、SimHash 查重与编辑遥测
- **代码位置**：
  - 孤立未调用函数（全仓 0 处业务调用）：
    - `src/modules/moderation/sandbox.ts:264`（`assertPostingRateLimit`）、`:408`（`assertNotMutedInCategory`）、`:439`（`hasActiveInviteFreeze`）
    - `src/modules/moderation/scoring.ts:298`（`scoreContentRiskV1`）、`:403`（`persistRiskSignal`）
    - `src/modules/moderation/turnstile.ts:154`（`sanitizeEditorSignals`）、`:219`（`signReadToken`）、`:240`（`verifyReadToken`）
  - 缺失接线的主链路：
    - `src/modules/community/topics.ts:227-360`（`createTopic` 直接 `INSERT ... status='published'`，入参不含 `signals`/`turnstile`）
    - `src/modules/community/comments.ts:75-330`（`createComment` 默认 `initialStatus='published'`，入参不含 `signals`/`turnstile`）
    - `src/app/api/topics/route.ts:39-75` 与 `src/app/api/topics/[id]/comments/route.ts:57-97`（Schema 解析 `signals`/`turnstile` 后直接丢弃）
- **现象与影响**：
  1. **分区禁言完全失效**：版主通过 `POST /api/admin/cases/[id]/local-action` 写入 `restrictions` 表禁言某用户后，该用户仍可继续在该分区发帖与回帖（击穿 `R026`）；
  2. **新人沙盒限频失效**：注册不足 7 天或获赞 <3 的新成员不受 30 分钟发帖冷却、3 分钟回帖冷却、每日 10 条回复上限约束（击穿 `Q033`）；
  3. **自动反垃圾评分失效**：任何灌水、模板重复文均直接 `published`，从不计算四维得分、从不写 `risk_signals`、从不自动进入 `pending_review` 或 `demoted`（击穿 `Q033`/`Q034`）。
- **修复建议**：在 `createTopic` 与 `createComment` 事务前置步骤统一接入 `assertNotMutedInCategory` → `assertPostingRateLimit` → `sanitizeEditorSignals` + `verifyReadToken` → `scoreContentRiskV1` → `persistRiskSignal`，按得分自动决定 `published` / `demoted` / `pending_review` 并同步创建待审 `cases`。

### RC1-F005 [P0] · Cloudflare Turnstile 人机验证在服务端与前端全链路零接入
- **代码位置**：
  - `src/modules/moderation/turnstile.ts:17`（`shouldRequireTurnstile`）与 `:39`（`verifyTurnstileToken`）：全仓业务代码 **0 处调用**
  - `src/app/api/auth/register/route.ts:43-73`、`src/app/api/auth/login/route.ts:49-78`、`src/app/api/auth/complete-signup/route.ts`、`src/app/api/auth/password/forgot/route.ts`、`src/app/api/topics/route.ts`、`src/app/api/topics/[id]/comments/route.ts`：均在 Zod Schema 接收可选 `turnstile` 字段后完全忽略
  - 前端 `src/ui/**`、`src/app/**`：零加载 `challenges.cloudflare.com/turnstile/v0/api.js` 与客户端 widget 渲染
- **现象与影响**：即便管理员开启 `features.turnstile=true` 并配置 `TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET_KEY`，登录、注册、找回密码及新成员长文/含外链发帖均不进行人机核验，无法防自动化批量注册与灌水，也未实现外部验证故障自动转人工队列。
- **修复建议**：封装复用 `<TurnstileWidget />` 组件按 `/api/auth/context` 开关条件加载；在上述 6 个认证与发帖写接口中读取 `features.turnstile` 并在需要时强制调用 `verifyTurnstileToken`（服务不可用时按规范降级人工审核队列）。

### RC1-F006 [P0] · 账号注销 7 日冷静期撤销链路彻底死锁（无 `closure` 邮件 + 撤销页强制登录重定向）
- **代码位置**：
  - `src/modules/privacy/erasure.ts:25-149`（`requestAccountDeletion` 生成 `cancelToken` 并写入 `auth_challenges(kind='delete_cancel')`，吊销用户全部会话并将 `users.status` 置为 `'closing'`，但**未调用 `enqueueMailJob` 发送 `closure` 邮件**）
  - `src/app/api/account/delete/route.ts:28-44`（仅返回 `{ jobId, dueAt, status: "closing" }`，`cancelToken` 彻底丢失）
  - `src/app/settings/privacy/confirm/page.tsx:16-19`（`if (!auth) redirect("/login?returnTo=/settings/privacy/confirm");`）
  - `src/ui/privacy/PrivacyConfirmClient.tsx:287-339`（未读取 `window.location.hash` 中的 `#token=`，且页面本身被登录守卫锁死）
- **现象与影响**：用户提交注销申请后，① 永远收不到含撤销令牌的 `closure` 邮件；② 即使拿到 `closure` 链接 `/settings/privacy/confirm#token=...`，访问该页会因会话已全部撤销被强制跳转 `/login`，而 `closing` 状态账号已被禁止登录（`src/modules/identity/oauth-common.ts:744`、`local-auth.ts`），导致**冷静期内撤销注销在真实浏览器中 100% 不可达**（击穿 `Q046`）。
- **修复建议**：
  1. 在 `requestAccountDeletion` 事务内必须调用 `enqueueMailJob` 投递 `closure` 邮件（携带 `expiresAt` 与 `token: cancelToken`）；
  2. 将 `/settings/privacy/confirm` 改为允许匿名访问撤销注销卡片（仅当存在会话时才展示导出与发起注销表单），并在客户端自动解析 `location.hash` 的 `token` 参数填入撤销表单。

### RC1-F007 [P0] · 41 封邮件模板中 22 封无业务触发点（含 9 封 `optional: false` 强制必达邮件）
- **代码位置**：对照 `mail/catalog.json`（41 封）逐一检索全仓 `enqueueMailJob` / `adapter.send`：
  - **已接通（19 封）**：
    - 直发（2 封）：`site_claim`（`src/modules/install/service.ts:244`）、`smtp_test`（`src/modules/admin/integrations.ts:352`）
    - HEAD 基线 `enqueueMailJob`（15 封）：`verify_email`、`existing_login`、`reset_password`、`provider_hint`、`setup_password`、`change_email`、`change_warning`、`security_changed`、`welcome`、`welcome_seed`、`invite_sent`、`waitlist_verify`、`waitlist_approved`、`waitlist_declined`、`award_reminder`
    - 并行 `worker-integrator` 新增（2 封）：`level_up`（`src/worker/jobs/growth.ts:170`）、`award_offer`（`src/worker/jobs/giveaway.ts:158`）
  - **完全零业务触发（22 封，全仓除 `MailView.tsx` 预览菜单外无任何触发代码）**：
    - **9 封强制必达（`optional: false`）**：`moderation_notice`（治理裁决与 14 日申诉入口）、`appeal_result`（申诉结果）、`invite_penalty_warning`（邀请处罚通知）、`export_ready`（数据导出就绪）、`closure`（注销撤销链接，见 `RC1-F006`）、`legal_update`（条款重大变更通知）、`system_upgrade_report`（升级结果报告）、`moderator_invite`（版主任命邀请）、`moderator_scope_changed`（版主辖区变更）
    - **13 封可选通知（`optional: true`）**：`notification_reply`、`notification_mention`、`notification_accepted`、`notification_featured`、`notification_subscribed`、`digest`（每日汇总）、`task_ready`、`giveaway_review`、`giveaway_cancelled`、`award_delivery`、`topic_request_result`、`entry_status`、`topic_permission`
- **影响**：用户无法收到账号注销撤销链接、数据导出就绪、治理裁决与申诉通知、版主任命与变更通知、条款更新通知、升级报告以及全部论坛互动/抽奖履约邮件通知，大量依赖邮件闭环的业务流断裂。
- **修复建议**：优先补齐全部 9 封 `optional: false` 强制系统邮件的同事务 `enqueueMailJob` 触发点，随后在通知与抽奖/任务事件流中补齐 13 封 `optional: true` 模板并统一走 `isTemplateAllowedByPrefs` 偏好抑制与一步退订头。

### RC1-F008 [P0] · `features.giveaways` 与 `features.memberGiveaways` 开关未在发起与报名链路拦截，违背安全基线与灾备冻结
- **代码位置**：
  - `src/modules/giveaways/service.ts:363-430`（`createGiveawayDraft` 仅检查 `features.physicalPrizes`，未校验 `features.giveaways` 与 `features.memberGiveaways`）
  - `src/modules/giveaways/participation.ts:137-220`（`enterGiveawayByButton` 未校验 `features.giveaways`）
  - `src/modules/giveaways/comment-entry-hook.ts:41-100`（`prepareCommentGiveawayEntry` 未校验 `features.giveaways`）
  - `src/app/api/giveaways/route.ts` & `src/app/api/giveaways/[id]/enter/route.ts`（路由层均未校验）
- **现象与影响**：`contracts/settings.json` 默认关闭生产抽奖（`features.giveaways: false`、`features.memberGiveaways: false`），且 `src/modules/releases/reconcile.ts` 在发奖前快照恢复时依赖将 `features.giveaways` 自动置 `false` 实现冻结保护。当前代码完全无视这两个开关，即使默认未开放或处于灾备冻结态，用户仍可直接调接口发起会员抽奖与提交真实报名（违反 `AGENTS.md` 第 7 条及 M7-05 要求）。
- **修复建议**：在 `createGiveawayDraft`、`submitGiveaway`、`enterGiveawayByButton`、`prepareCommentGiveawayEntry` 事务内强制读取 `settings.features`：`features.giveaways !== true` 时一律返回 403/409 拒绝真实报名与新活动提交；非官方活动额外强制校验 `features.memberGiveaways === true`。

### RC1-F009 [P0] · 后台集成配置（`secrets` / `integration:*`）与运行时适配器完全脱节，且 OAuth/One Tap 路由未校验功能开关
- **代码位置**：
  - `src/modules/admin/integrations.ts:167-285`：`updateIntegrationConfig` 将 SMTP 密码加密存入 `secrets(config_key='smtp:password')`、将非 SMTP 开关写入 `settings(config_key='integration:<service>')`，但：① `resolveEffectiveSmtpConfig()`（`:260`）为模块私有函数未导出，全仓仅 `testIntegrationConnection` 自用；② `src/worker/jobs/mail.ts:19-46` 仍只读 `BOOTSTRAP_SMTP_URL` 环境变量；③ 非 SMTP 写入的 `integration:<service>` 与前台/策略使用的 `settings(config_key='features')` 是两套互不连通的存储！
  - `src/modules/identity/google.ts:47`、`github.ts:30`、`onetap.ts:75`、`src/modules/moderation/turnstile.ts:46`、`src/modules/media/storage.ts:207`、`src/modules/search/meili.ts:46`：全部运行时适配器均直接读 `process.env.*`，从不读取 `secrets` 表或 `integration:*`。
  - `src/app/api/auth/oauth/[provider]/route.ts:35-100`、`src/app/api/auth/google/challenge/route.ts:18-48`、`src/app/api/auth/google/onetap/route.ts:23-62`：均未校验 `settings.features.google` / `features.github` / `features.oneTap`！
- **现象与影响**：
  1. 管理员在 `/admin/smtp` 保存正式 SMTP 配置与密码后，仅「测邮」按钮生效，全站真实业务发信仍走引导期 `BOOTSTRAP_SMTP_URL`；
  2. 管理员在 `/admin/auth` 或 `/admin/storage` 切换集成开关，修改的是 `integration:*` 而非 `features.*`，前台与后端行为不同步；
  3. 即使站点关闭 `features.google` / `features.github` / `features.oneTap`，只要环境变量配了凭据，用户仍可直接 POST OAuth/One Tap 接口绕过开关登录注册。
- **修复建议**：导出统一的 `resolveEffectiveSmtpConfig()` 供 Worker 邮件消费者实时加载（并在 `settings.published` 时热刷新）；将 `/admin/integrations/[service]` 的 `enabled` 变更与 `settings.features` 设为单一事实源；在 OAuth 与 One Tap 全部入口路由强制校验 `features.{google,github,oneTap}`。

### RC1-F010 [P0] · 站点公开前缺主体/法律阻断校验未接入，且法律重大更新强制重签未拦截写入
- **代码位置**：
  - `src/modules/legal/service.ts:161`（`validateLegalPublicationReadiness`）、`:255`（`publishLegalRevision`）全仓 **0 处调用**
  - `src/modules/site/service.ts:340-388`（`updateSection` 发布 `section === "site"` 且 `public: true` 时未调用 `validateLegalPublicationReadiness` 校验运营方主体与 4 份必选已发布法律文档）
  - `src/modules/privacy/legal-admin.ts:388`（`getPendingMandatoryConsents` 全仓 **0 处调用**）
  - `src/modules/community/topics.ts`、`comments.ts`、`src/modules/giveaways/` 与全仓 `.tsx`：发帖/回帖/报名未拦截未重签强制条款用户，前端无重签弹窗调用 `POST /api/legal/consent`
- **现象与影响**：① 未填运营主体与未发布必选条款时，管理员可直接通过 `PUT /api/admin/settings` 将 `site.public` 设为 `true`（击穿 `Q013`）；② 发布 `mandatory=true` 的法律条款更新后，老用户无需重签仍可继续发帖、回帖、报名，且前端无任何重签引导（击穿 `Q044`）。
- **修复建议**：在 `SiteSettingsService.updateSection` 发布 `site.public=true` 前强制调用 `validateLegalPublicationReadiness` 校验；在内容与活动写入入口校验 `getPendingMandatoryConsents` 返回 409 `LEGAL_CONSENT_REQUIRED`（放行阅读、导出、申诉、退出与注销），并在前端全局挂载条款重签确认对话框对接 `POST /api/legal/consent`。

### RC1-F011 [P0] · 成长自然贡献 XP 永不成熟/冲正、4/6 默认种子任务永不触发、讨论核心站内通知未接入
- **代码位置**：
  - `src/modules/growth/service.ts:449`（`reverseXpEntry`）与 `:621`（`processMaturedContributionEvents`）：全仓 **0 处调用**
  - `src/modules/tasks/service.ts:249`（`recordTaskEvent`）：全仓仅 `src/modules/checkins/service.ts` 一处调用；`profile`（完善资料）、`first_topic`（首次发帖）、`save_today`（每日收藏）、`useful_answers`（累计 5 次有用回答并授 `helper` 徽章）在 `account/profile.ts`、`community/topics.ts`、`wallet/service.ts` 均 **0 处调用**
  - `src/modules/community/topics.ts`、`src/modules/community/comments.ts`、`src/modules/wallet/service.ts`：未调用 `enqueueNotification` 写入回复（`reply`）、`@提及`（`mention`）、采纳（`accepted`）、精华（`featured`）、关注主题更新（`subscribed`）及打赏（`award`）站内通知
- **现象与影响**：普通用户在社区正常发帖、获赞、被采纳后既不会获得/冲正成长经验，也无法完成 6 个默认任务中的 4 个，更不会收到回复、`@提及`、采纳、打赏与关注更新站内通知（击穿 `Q031`、`Q055`、`Q057` 端到端链路）。
- **修复建议**：在 `topics.ts`、`comments.ts`、`wallet/service.ts`、`account/profile.ts` 补齐 `recordTaskEvent`、`enqueueNotification` 及待成熟/冲正成长事件发射，并在 Worker 定时调度中接入 `processMaturedContributionEvents`。

---

## P1 重要级缺陷（11 条）

### RC1-F012 [P1] · OpenAPI 契约缺失 `POST /api/account/jobs/{id}/download`，且现有 GET 下载缺少近期再认证与 CSRF
- **代码位置**：
  - `contracts/openapi.json` & `contracts/endpoints.csv:49`：定义 `POST /api/account/jobs/{id}/download`（权限 `R`，一次下载）
  - `src/app/api/account/jobs/[id]/download/route.ts:12-35`：仅导出 `GET`（无 `POST`，按契约调 POST 返回 `405`），且仅调用 `requireAuthenticatedSession` 未传 `requireRecentElevation: true`，无 CSRF 校验
  - `src/ui/privacy/PrivacyConfirmClient.tsx:235-240`：使用 `<a href="/api/account/jobs/${id}/download">` GET 导航触发
- **影响**：违背 OpenAPI 契约与 `docs/11-privacy.md` 安全要求（导出文件一次下载应防跨站预取与浏览器历史缓存，且必须 5 分钟内再认证）；同时 `mail/catalog.json` `export_ready` 承诺的“重新验证身份下载”未兑现。
- **修复建议**：将路由改为 `POST`（强制 `requireRecentElevation: true` + `assertWriteRequestSecurity`），前端改用带 `X-CSRF-Token` 的 `fetch(..., { method: "POST" })` 接收 Blob 触发浏览器下载。

### RC1-F013 [P1] · 权限守卫与契约偏差 4 处（取消隐私任务缺近期认证、外链举报越权给版主、普通用户可传 `brand` 图、邀请冻结未拦截发码）
- **代码位置**：
  - `src/app/api/account/jobs/[id]/cancel/route.ts:19`：`endpoints.csv:48` 要求 `R`（近期再认证），代码仅调用 `requireAuthenticatedSession(request, { appUrl })`，未传 `requireRecentElevation: true`
  - `src/app/api/admin/links/reports/route.ts:11`：`endpoints.csv:194` 要求 `A`（管理员），代码传 `action: "mod:access"` 允许版主读取外链举报列表
  - `src/app/api/uploads/route.ts:62-66`：未限制 `meta.purpose === "brand"` 必须为 `admin`/`owner`，任意登录用户均可上传图片至 `brand/` 私有前缀
  - `src/modules/invites/service.ts:154-225`：`createPersonalInvite` 未调用 `hasActiveInviteFreeze` 或查询 `restrictions(kind='invite_freeze')`，被管理员冻结发码权限的用户仍可继续创建个人邀请码
- **影响**：存在权限边界松动与治理处罚失效风险。
- **修复建议**：逐项补齐上述 4 处权限校验（`cancel` 加 `requireRecentElevation: true`；`links/reports` 核对规范收紧为管理员权限或同步修订契约与 ADR；`uploads` 拦截非管理 `brand` 用途；`createPersonalInvite` 强制调用 `hasActiveInviteFreeze`）。

### RC1-F014 [P1] · 锁帖后主题及楼层内全部配图对访客与非作者返回 404 裂图
- **代码位置**：`src/modules/media/service.ts:192`（`const isPublic = topic.status === "published" && topic.cat_status === "active";`）与 `:227-229`（`cm.topic_status === "published"`）
- **现象与影响**：被锁定的主题（`topics.status = 'locked'`）在论坛页面、搜索、sitemap、Markdown 镜像中均属公开可读内容，但 `GET /api/uploads/[id]` 漏判 `'locked'` 状态，导致锁帖瞬间该主题及全部回复中的配图对游客和普通读者全部返回 404 裂图。
- **修复建议**：将第 192 行与第 228 行判断条件统一修正为 `(status === "published" || status === "locked")`。

### RC1-F015 [P1] · 前台 6 项核心用户交互入口缺失与孤儿页未挂导航
- **代码位置**：
  1. **全站无「退出登录」按钮**：`src/ui/layout/SiteHeader.tsx:167-238` 成员菜单无退出项，全仓 `.tsx` 零调用 `POST /api/auth/logout`；
  2. **前台无内容「举报」入口**：`src/ui/forum/TopicDetailClient.tsx`（`ReactionActionBar`）仅含赞/踩/收藏/打赏，全仓 `.tsx` 零调用 `POST /api/reports`（违背 `R003`）；
  3. **抽奖草稿编辑与数字码上传 UI 缺失**：`src/ui/giveaways/GiveawayDetailClient.tsx:180-192` 发起人草稿栏仅有「提交审核」，全仓 `.tsx` 零调用 `PATCH /api/giveaways/{id}` 与 `POST /api/giveaways/{id}/stock`（导致数字码活动前端无法入库提审、驳回后无法编辑重提）；
  4. **中奖待领取列表未链接领奖页**：`src/app/me/giveaways/page.tsx:183-188`「待领取」Tab 按钮指向 `/giveaways/${item.giveawayId}` 而非 `/me/giveaways/${item.giveawayId}/claim`，详情页也无领奖跳转入口；
  5. **我的主题申请列表与撤销 UI 缺失**：`src/app/me/posts/MyPostsClient.tsx` 未接入 `GET /api/account/topic-requests` 与 `DELETE /api/account/topic-requests/{id}`；
  6. **隐私偏好横幅未挂载 & `/ruling` 孤儿页**：`src/ui/privacy/CookieConsentBanner.tsx` 未在 `AppFrame`/`RootLayout` 渲染；公开裁决页 `src/app/ruling/page.tsx` 未挂入 `SiteFooter.tsx` 或导航栏。
- **影响**：多项已实现后端 API 的业务流程在真实浏览器操作中无交互入口，违反 `AGENTS.md` 第 3 条“页面必须能从导航到达，控件必须可操作”。
- **修复建议**：逐项补齐前端入口并纳入 Playwright E2E 操作验收。

### RC1-F016 [P1] · 16 个 `settings` 配置分区中 11 个分区大面积硬编码，后台修改发布后不生效
- **代码位置**（汇总统计详见 `docs/RC1-FEATURE-COVERAGE.md`）：
  - `brand`：`src/app/layout.tsx:29-37, 61-71` 未将 `brand.{theme,accent,fontSize,width,leftNav}` 注入 `AppearanceProvider`/`APPEARANCE_INIT_SCRIPT`，`icons` 写死静态 `/favicon.svg` 未读 `brand.iconId`，`brand.ogId` 未读，`lang="zh-CN"` 未读 `site.locale`（违背 `Q039`“改色前台同步”）；
  - `community`：`topics.ts:21,23`（`TOPICS_PER_PAGE=35`, `MAX_TOPIC_TAGS=3`）、`comments.ts:27,29,30`（`REPLIES_PER_PAGE=30`, `HOT_SCORE_THRESHOLD=5`, `HOT_COMMENT_LIMIT=3`）、`community-read/pagination.ts:5-8`（`MAX_GLOBAL_PINS=3`, `MAX_CATEGORY_PINS=3`）、`media/images.ts:9`（`MAX_UPLOAD_BYTES=5MiB`）全部写死常量，无任何模块调用 `getEffectiveSection("community")`；
  - `moderation`：`sandbox.ts:15`、`scoring.ts:5-6`、`cases.ts:22` 全部写死默认值，无模块调用 `getEffectiveSection("moderation")`；
  - `privacy`：`erasure.ts:9`（`DEFAULT_DELETION_GRACE_DAYS=7`）、`export.ts:9`（`EXPORT_TTL_HOURS=24`）写死，`optionalDefault`/`languages` 未读；
  - `mail`：`digestHour`/`interactionDefault` 全仓 0 读取；
  - `giveaways`：`service.ts`、`fulfilment.ts:22`（`MAX_AWARD_ROUND=3`）、`stock.ts:11`（`MAX_STOCK_BATCH_SIZE=100`）写死，`minHostLevel`/`minHostDays`/`claimDays`/`maxReplacementRounds`/`maxEntries`/`maxUnits` 等 12 项未读 `settings.giveaways`；
  - `outbound`：`classify.ts:4`（`MAX_OUTBOUND_URL_BYTES=2048`）、`service.ts:13-14`（`LEGACY_REF_TTL_MS=10m`, `OUTBOUND_CHALLENGE_TTL_MS=5m`）及 `reportRetentionDays=30` 写死；
  - `moderators`：`scopes.ts:16-18`（`DEFAULT_TERM_DAYS=90`, `DEFAULT_INVITATION_DAYS=7`, `MAX_CATEGORY_PINS=3`）与 `cases.ts:26`（`MAX_MOD_PIN_DAYS=7`）写死；
  - `topicAuthor`：`topic-roles/service.ts:30-31`（`MAX_TOPIC_UPDATES_PER_DAY=3`, `TOPIC_UPDATE_MAX_CHARS=1000`）写死；
  - `features`：`onlineUpgrade`、`editorTelemetry`、`memberGiveaways`、`giveaways` 均未在运行时生效。
- **影响**：后台 `/admin/settings`、`/admin/appearance` 修改并发布配置后前台与业务接口行为不变，违背配置驱动设计与 `Q039`。
- **修复建议**：将上述模块的运行时阈值统一改为通过带缓存的 `SiteSettingsService.getEffectiveSection(...)` 读取（保留现有常量仅作 fallback 默认值），并将 `brand` 默认主题/强调色/图标/locale 注入 `RootLayout`。

### RC1-F017 [P1] · `suppressions` 表零写入 + 3 张风控/履历表只写零读
- **代码位置**：
  - `src/modules/mail/queue.ts:276-288, 381-387`：`processMailJob` 仅 `SELECT FROM suppressions`，遇到 `permanent_5xx` 硬退信直接 `finalize("failed")` 从不 `INSERT INTO suppressions`；全仓 85 表中 `suppressions` 是唯一零写入业务表；
  - `moderator_history`（仅 `src/modules/moderators/scopes.ts` 写入，0 读取）、`progress_events`（仅 `src/modules/tasks/service.ts` 写入，0 读取）、`risk_signals`（仅 `src/modules/moderation/scoring.ts` 写入，0 读取）。
- **影响**：硬退信邮箱持续尝试投递会损害发信域信誉；审核员在案件详情页看不到 `risk_signals` 风险评分拆解，所有者也无法在后台审阅版主变更履历 `moderator_history`。
- **修复建议**：对明确的永久 5xx 收件人不存在/拒收错误自动写入 `suppressions` 并在邮件后台提供只读/解除入口；在 `GET /api/admin/cases/[id]` 补出 `risk_signals`，在 `/admin/moderators` 补出 `moderator_history`。

### RC1-F018 [P1] · `compose.yaml` 硬编码固定项目名、容器名、卷名与宿主机端口，阻碍全新干净隔离验收
- **代码位置**：`compose.yaml:1, 6, 17, 19, 32, 36, 38, 50, 56, 58, 72, 75-76, 92, 108, 134, 164, 190-199`
- **现象与影响**：文件顶层硬编码 `name: openforum`，7 个服务全部写死 `container_name: openforum-*` 与固定宿主机端口（`5434/6381/7702/1027/8027/3000/9102`），5 个卷全部写死绝对 `name: openforum_*`。若在同一宿主机用独立 `COMPOSE_PROJECT_NAME=openforum_rc1_clean` 起全新干净环境验收，会直接与现有容器/端口/卷冲突覆盖。
- **修复建议**：移除顶层固定 `name`、各服务 `container_name` 与各卷绝对 `name`（由 `COMPOSE_PROJECT_NAME` 自动隔离前缀），所有宿主机端口改为环境变量可覆盖（如 `127.0.0.1:${POSTGRES_PORT:-5434}:5432`）。

### RC1-F019 [P1] · GitHub Actions CI 流水线缺失契约校验、Worker/Updater 构建、集成测试与容器构建
- **代码位置**：`.github/workflows/ci.yml:32-49`
- **现象与影响**：CI 仅执行 `docker compose config --quiet`、`pnpm typecheck`、`pnpm lint`、`pnpm test`（仅 `tests/unit`）、`pnpm build`；缺失 `pnpm verify:contracts`、`pnpm worker:build`、`pnpm updater:build`、PostgreSQL/Redis 服务容器迁移与种子校验、`pnpm test:integration`、`pnpm test:e2e` 及 `docker build`（`web`/`worker`/`updater` 三目标）。这是导致 `Dockerfile` Worker 入口写错、Updater 漏构建等 P0 问题逃逸 CI 的根因。
- **修复建议**：在 CI 中补全 `verify:contracts`、`worker:build`、`updater:build`、`services: { postgres, redis }` + `db:migrate` + `db:seed` + `test:integration`，并增加三目标 `docker build` 校验。

### RC1-F020 [P1] · 后台非 SMTP 集成“测试连接”仅检查环境变量非空，属于假阳性校验
- **代码位置**：`src/modules/admin/integrations.ts:415-440`
- **现象与影响**：对 `google`、`github`、`turnstile`、`storage`、`meilisearch` 执行 `POST /api/admin/integrations/[service]/test` 时，代码仅判断 `isServiceConfiguredByEnv(service)` 环境变量非空即返回 `status: "succeeded"`，即使 Meilisearch 已停机、S3 桶密钥错误或网络不通也会误报成功。
- **修复建议**：为 `meilisearch` 增加真实 `/health` 探针，为 `storage`（S3/R2）增加 `HeadBucketCommand` 探针，为 `google` 增加 JWKS 端点可达性校验，明确区分 `CONFIGURED_NOT_LIVE_TESTED` 与真实连通通过。

### RC1-F021 [P1] · 3 项宣称自动执行的周期作业未挂调度器（版主到期清理、成长贡献 24h 成熟、每日汇总邮件）
- **代码位置**：
  - `src/modules/moderators/scopes.ts:848`（`expireOverdueScopes`）：全仓 **0 处调用**（未挂 `src/worker/main.ts` 或 `cleanup.ts`）
  - `src/modules/growth/service.ts:621`（`processMaturedContributionEvents`）：全仓 **0 处调用**
  - `mail/catalog.json` `digest`（每日汇总）：无聚合服务函数，也无按 `settings.mail.digestHour` 触发的定时任务
- **影响**：版主任期到期后 `moderator_scopes.state` 不自动更新为 `expired`、其名下未决案件租约不自动释放（击穿 `R023`）；发帖/点赞/采纳 24h 成熟成长经验不自动发放；开启每日邮件汇总的用户收不到 `digest` 邮件。
- **修复建议**：在 `src/worker/main.ts` 周期调度器中接入 `expireOverdueScopes` 与 `processMaturedContributionEvents`，并补齐 `digest` 每日汇总聚合与调度（尊重 `mail.digestHour` 与用户退订偏好）。

### RC1-F022 [P1] · 数据导出任务在 Next.js 请求进程内 fire-and-forget 执行，无崩溃恢复机制
- **代码位置**：`src/app/api/account/export/route.ts:30`（`void buildAndStoreExportJob(job.id).catch(() => undefined);`）
- **现象与影响**：导出打包在 Web 请求进程内异步执行且吞掉异常，若 Web 进程重启、扩缩容或 OOM，对应 `privacy_jobs` 会永久停留在 `processing` 状态且无租约回收机制（与 `docs/11-privacy.md` 要求的 Worker 异步执行背离）。
- **修复建议**：`POST /api/account/export` 仅写 `privacy_jobs(status='queued')` 与 `outbox(kind='privacy.requested')`，完全交由独立 Worker 消费并支持租约超时自动重跑。

---

## P2 建议级缺陷（4 条）

### RC1-F023 [P2] · 外链确认端存在明文回退 CSRF 密钥，且 `PUT /api/preferences` 未校验双提交 CSRF
- **代码位置**：
  - `src/app/(exit)/jump/[ref]/continue/route.ts:23`（硬编码兜底字符串 `"openforum-outbound-dev-csrf-secret"`）
  - `src/app/api/preferences/route.ts:55`（仅调 `validateOriginAndFetchMetadata`，未校验双提交 CSRF 令牌）
- **影响**：外链回退密钥违背 fail-closed 密钥管理原则；`PUT /api/preferences` 虽受同源 `Origin/Referer` 校验保护，但与全站双提交 CSRF 一致性基线不统一。
- **修复建议**：删除 `continue/route.ts:23` 的明文兜底密钥改为缺配置直接抛错；为 `PUT /api/preferences` 补齐双提交 CSRF 校验（与匿名 `browserHash` 绑定）。

### RC1-F024 [P2] · `/settings/privacy/confirm` SSR 初始注入的 CSRF 令牌未写入 Cookie
- **代码位置**：`src/app/settings/privacy/confirm/page.tsx:48`
- **现象与影响**：服务端调用 `issueCsrfToken(...)` 传入 `PrivacyConfirmClient` 但未通过 `Set-Cookie` 同步到浏览器，依赖客户端 `useEffect` 拉 `/api/auth/context` 覆盖；慢网或刚渲染完成即提交会短暂触发 `CSRF_INVALID`。
- **修复建议**：移除 SSR 无效的 `issueCsrfToken` 生成，统一在客户端就绪前禁用提交按钮或复用已下发的 Cookie。

### RC1-F025 [P2] · 契约边界小偏差与运维探针防护细化
- **代码位置**：
  - `src/app/api/giveaways/preview-policy/route.ts`：未登记于 `contracts/openapi.json` / `contracts/endpoints.csv` 的额外 API 路由；
  - `src/app/api/readyz/route.ts`：`endpoints.csv` 标注为内部接口 `I`，目前未做应用层来源 IP 限制（直接返回 PG/Redis 状态 JSON），需在反向代理配置与运维手册明确限制外网访问，或在应用层校验回环/内网来源。
- **修复建议**：将 `/api/giveaways/preview-policy` 同步补入契约或收敛为前端纯逻辑；在 `/api/readyz` 或反向代理清单明确内网隔离。

### RC1-F026 [P2] · 前序单测/集成测试存在“绕过主链与空 hook 假绿”的系统性盲区
- **代码位置**：
  - `tests/unit/m7-ops-updater.test.ts` 与 `tests/integration/m7-ops-updater.test.ts`（传入空/不完整 hooks，与 #142 严格 `CAPABILITY_MISSING` 语义冲突，需同步补齐测试夹具）；
  - `tests/unit/m5-mod-roles.test.ts`、`tests/integration/m5-mod-roles.test.ts`、`tests/integration/m6-privacy-outbound.test.ts` 等大量用例直接调用内部服务函数（如 `scoreContentRiskV1`、`assertNotMutedInCategory`、`requestAccountDeletion` 拿返回值 `cancelToken`），绕过了真实 HTTP 路由、前端页面与 Worker 进程。
- **修复建议**：RC.1 整改验收必须以**真实 HTTP API + 真实独立 Worker/Updater 进程 + 真实浏览器 E2E** 贯穿验证，禁止仅以内部函数单测代替生产路径验证。
