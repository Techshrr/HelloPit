# OpenForum RC.1 全量功能覆盖与资产追溯矩阵

- **审计基线**：Git `main` HEAD `d6b1574`（含同步标注并行整改 P0-01/P0-02 状态）
- **核心覆盖率汇总**：

| 审计维度 | 规范基线数 | 源码完整达标 | 存在缺口 / 部分生效 | 关键缺口摘要 |
| --- | ---: | ---: | ---: | --- |
| **77 个工作包（`TASKS.md`）** | 77 | **21**（`VERIFIED`） | **55**（26 `BLOCKED_P0` + 29 `PARTIAL_P1`）+ **1** `PENDING_EXTERNAL` | 主链路未接线、邮件/UI/配置/容器缺口详见各行 |
| **85 张数据库表（`src/db/schema`）** | 85 | **81**（读写闭环，列与字典 0 偏差） | **4**（1 只读零写 + 3 只写零读） | `suppressions` 0 写；`moderator_history`/`progress_events`/`risk_signals` 0 读 |
| **210 个 OpenAPI 操作** | 210 | **209** 有路由实现（其中 175 有 UI/SSR 调用） | **1** 缺方法 + **4** 权限/契约偏差 + **10** 缺前台交互入口 | 缺 `POST /api/account/jobs/{id}/download`；缺退出/举报/重签/抽奖库存等 UI |
| **41 封邮件模板（`mail/catalog.json`）** | 41 | **17**（HEAD 已接通）+ **2**（并行 worker 新增） | **22**（9 强制 + 13 可选完全零触发） | `closure`/`export_ready`/`moderation_notice`/`moderator_invite` 等 22 封无触发 |
| **16 个 `settings` 配置分区** | 16 | **5**（完整或核心生效） | **11**（写死默认值或不生效） | `brand`/`community`/`moderation`/`privacy`/`mail`/`giveaways`/`outbound`/`moderators`/`topicAuthor` 等 |
| **82 个页面（`src/app/**/page.tsx`）** | 82 | **79** 可达且有真实逻辑 | **3**（1 死锁 + 2 导航缺失） | `/settings/privacy/confirm` 撤销死锁；`/ruling` 未挂导航；`/invite/[code]` 靠邮件进入 |

---

## 一、77 个工作包完整追溯矩阵（`需求 → 页面 → API → 服务 → 数据库 → 异步任务 → 实际状态`）

状态定义：
- `VERIFIED`：经源码核查页面/API/服务/表/约束完整闭环，无 P0/P1 阻断。
- `PARTIAL_P1`：主功能存在，但存在 P1 级配置写死、前端入口缺失、权限/契约偏差或辅助定时任务缺位。
- `BLOCKED_P0`：核心业务或安全链路存在 P0 级断裂或未接线，前序 PASS 不可采信。
- `PENDING_EXTERNAL`：受外部真实凭据或运营主体签署限制（且单独注明代码本身缺口）。

### M0 新工程与边界（4 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M0-01** 核对空目录与隔离资源 | Q001 | — | — | 根配置 / `.gitignore` | — | — | `VERIFIED`（`.gitignore` 已锚定根目录） |
| **M0-02** 锁定工具链和工程脚手架 | Q002 | — | — | `package.json` / `tsconfig*.json` | — | `.github/workflows/ci.yml` | `PARTIAL_P1`（`RC1-F019` CI 缺契约/Worker/Updater/集成测试/容器构建） |
| **M0-03** 建立 HTTP 与可观察性底座 | Q003 | `/maintenance`, `/not-found`, `/error` | `src/proxy.ts` | `src/lib/http/*`, `src/lib/logger.ts` | — | 维护态 503 | `PARTIAL_P1`（`RC1-F003` 维护态未联动 `UPDATER_MAINTENANCE_FILE`） |
| **M0-04** 编排隔离服务与健康检查 | Q004 | — | `/api/healthz`, `/api/readyz` | `src/lib/health/checks.ts` | — | `Dockerfile`, `compose.yaml` | `BLOCKED_P0`（`RC1-F003` Worker 入口错误/缺 Updater 阶段/网络不通；`RC1-F018` 固定资源名端口） |

### M1 契约与数据库（5 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M1-01** 冻结接口和字段权限 | Q005 | — | `contracts/openapi.json` (210 ops) | `src/contracts/*`, `scripts/verify-contracts.ts` | — | — | `PARTIAL_P1`（`RC1-F012` 缺 POST download；`RC1-F025` 未登记 `preview-policy`） |
| **M1-02** 生成全域 Drizzle 模型 | Q006 | — | — | `src/db/schema/*` | 85 表 / 909 列 + `drizzle/0000-0002` | — | `VERIFIED`（表列与字典 0 偏差，复合外键/CHECK/触发器完整） |
| **M1-03** 角色、索引和幂等初始化 | Q007 | — | — | `src/db/seed.ts`, `ops/db/roles.sql` | 不可变 10 表权限 + 索引 | `db:migrate`, `db:seed` | `VERIFIED` |
| **M1-04** 加密、限流和队列 | Q008 | — | — | `src/lib/{crypto,rate-limit}.ts` | `rate_windows`, `outbox`, `deliveries` | `src/worker/{main,outbox,jobs/*}` | `BLOCKED_P0`（`RC1-F001` 基线 Worker 空消费者与无调度器，并行整改 P0-01 中） |
| **M1-05** 实现配置修订与功能开关 | Q009 | `/admin/settings` | `GET/PUT /api/admin/settings` | `src/modules/site/*` | `settings`, `audit`, `outbox` | `settings.published` | `PARTIAL_P1`（`RC1-F016` 11/16 分区写死不生效；`RC1-F010` 公开未校主体） |

### M2 设计基座与启动链（5 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M2-01** 基础组件、图标与可替换品牌 | Q010 | 全站 `SiteBrand`, `/credits` | `/site.webmanifest`, `/api/uploads/[id]` | `src/ui/primitives/*`, `src/ui/brand/*` | `settings(brand)`, `assets` | — | `PARTIAL_P1`（`RC1-F016` `layout.tsx` 图标写死静态路径未用 `brand.iconId` 且未注入 `brand.accent`） |
| **M2-02** 页面框架、显示偏好和槽位 | Q011 | `ForumShell`, `DetailShell`, `AdminShell` | — | `src/ui/layout/*`, `src/ui/appearance/*` | `settings(brand)` | — | `PARTIAL_P1`（`RC1-F015` 顶栏无退出登录、`CookieConsentBanner` 未挂载、`/ruling` 未挂导航；`RC1-F016` 默认外观配置未注入） |
| **M2-03** 邮件渲染与本地投递 | Q012 | `/admin/mail`, `/admin/smtp` | `/api/mail/unsubscribe`, `/api/admin/mail/*` | `src/modules/mail/*` | `mail_jobs`, `mail_logs`, `suppressions` | Worker 邮件轮询 | `BLOCKED_P0`（`RC1-F007` 22 封零触发；`RC1-F009` Worker 不读 `/admin/smtp`；`RC1-F017` `suppressions` 0 写） |
| **M2-04** 政策版本与安装向导 | Q013 | `/install`, `/legal/[slug]` | `/api/install/{enroll,claim}` | `src/cli/claim.ts`, `src/modules/{install,legal}/*` | `auth_challenges`, `users`, `legal_documents` | 直发 `site_claim` | `BLOCKED_P0`（`RC1-F010` `validateLegalPublicationReadiness` 0 调用，缺主体可直接公开） |
| **M2-05** 认证基础与管理二步 | Q014 | `/auth/challenge`, `/settings/security` | `/api/auth/{reauth,challenge,mfa/*}` | `src/modules/identity/{session,mfa,authorize}.ts` | `user_sessions`, `mfa_factors`, `recovery_codes` | — | `VERIFIED` |

### M3 注册、登录与个人安全（8 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M3-01** 统一建号、注册码和种子窗口 | Q015 | `/complete-signup` | `POST /api/auth/complete-signup` | `src/modules/identity/registration.ts` | `users`, `pending_signups`, `invites`, `redemptions`, `wallets`, `transfers`, `entries`, `consents`, `user_badges` | `mail.welcome*` + `mail_jobs` | `VERIFIED`（注：Turnstile 缺口见 `RC1-F005`） |
| **M3-02** 邮箱注册、登录和退出 | Q016 | `/register`, `/verify-email`, `/login` | `/api/auth/{context,register,verify-email,login,logout,me}` | `src/modules/identity/local-auth.ts` | `users`, `pending_signups`, `auth_challenges`, `user_sessions` | `verify_email` / `existing_login` | `PARTIAL_P1`（`RC1-F015` 全站无退出按钮；`RC1-F005` 丢弃 `turnstile`） |
| **M3-03** 重置、增设密码与换邮 | Q017 | `/forgot-password`, `/reset-password`, `/settings/security/confirm` | `/api/auth/password/*`, `/api/auth/email/*` | `src/modules/identity/password-email.ts` | `users`, `auth_challenges`, `user_sessions` | `reset_password`, `provider_hint`, `setup_password`, `change_email`, `change_warning`, `security_changed` | `VERIFIED`（注：忘记密码缺 Turnstile 见 `RC1-F005`） |
| **M3-04** Google 授权与绑定 | Q018 | `/login`, `/auth/link`, `/settings/security` | `/api/auth/oauth/google`, `.../callback`, `/api/auth/link` | `src/modules/identity/{google,oauth-common}.ts` | `identities`, `auth_challenges`, `pending_signups` | `security_changed` | `BLOCKED_P0`（`RC1-F009` 路由未校验 `features.google` 开关且仅读 env） |
| **M3-05** GitHub 授权与候补豁免 | Q019 | `/login`, `/auth/link`, `/settings/security` | `/api/auth/oauth/github`, `.../callback`, `/api/auth/pending/email` | `src/modules/identity/{github,oauth-common}.ts` | `identities`, `auth_challenges`, `pending_signups` | `verify_email`, `security_changed` | `BLOCKED_P0`（`RC1-F009` 路由未校验 `features.github` 开关且仅读 env） |
| **M3-06** One Tap 与回退 | Q020 | `/login`, `/register` (`GoogleOneTap.tsx`) | `/api/auth/google/{challenge,onetap}` | `src/modules/identity/onetap.ts` | `auth_challenges`, `identities`, `pending_signups` | — | `BLOCKED_P0`（`RC1-F009` 路由未校验 `features.oneTap` 开关） |
| **M3-07** 模式、候补与邀请码中心 | Q021 | `/waitlist`, `/invite/[code]`, `/settings/invites` | `/api/invites/{validate,my,my/[id],waitlist}` | `src/modules/invites/service.ts` | `invites`, `invite_quotas`, `waitlist`, `redemptions` | `invite_sent`, `waitlist_verify` | `PARTIAL_P1`（`RC1-F013` 未校验 `hasActiveInviteFreeze` 邀请冻结；`RC1-F016` 月配额与有效期默认值写死） |
| **M3-08** 个人资料、设备、绑定管理 | Q022 | `/u/[username]`, `/settings/{profile,security}` | `/api/users/[username]`, `/api/account/{profile,sessions/*}`, `/api/auth/identities/[provider]` | `src/modules/account/*`, `src/modules/identity/account-security.ts` | `users`, `user_sessions`, `identities`, `mfa_factors` | `security_changed` | `PARTIAL_P1`（`RC1-F011` 完善资料未触发 `profile` 任务事件） |

### M4 论坛主干与成长/活动/楼主（18 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M4-01** 服务端渲染与榜单 | Q023 | `/`, `/c/[slug]`, `/tag/[slug]` | `GET /api/topics`, `GET /api/categories` | `src/modules/community-read/*` | `topics`, `categories`, `tags`, `topic_tags`, `announcements` | — | `PARTIAL_P1`（`RC1-F016` `topicsPerPage`/`maxPinCount` 写死常量） |
| **M4-02** Markdown 与代码展示 | Q024 | `/t/[id]`, `ProseWithCopy` | `POST /api/preview` | `src/modules/community/render.ts` | `outbound_links` | — | `VERIFIED` |
| **M4-03** 图片适配器与清理 | Q025 | 编辑器上传 | `POST /api/uploads`, `GET /api/uploads/[id]` | `src/modules/media/*` | `assets`, `asset_links` | 孤儿资产 24h 清理 | `PARTIAL_P1`（`RC1-F014` 锁帖配图 404；`RC1-F013` 普通用户可传 `brand`；`RC1-F001` 基线清理未调度） |
| **M4-04** 发帖、标签与草稿 | Q026 | `/new`, `/drafts` | `POST /api/topics`, `/api/drafts/*`, `/api/tags/suggest` | `src/modules/community/{topics,drafts,taxonomy}.ts` | `topics`, `topic_tags`, `tags`, `tag_suggestions`, `drafts`, `idempotency` | `topic.published` | `BLOCKED_P0`（`RC1-F004` 无沙盒/禁言/评分/遥测；`RC1-F005` 无 Turnstile；`RC1-F010` 无强制重签拦截；`RC1-F011` 无首帖任务） |
| **M4-05** 编辑、撤回和锁帖 | Q027 | `/t/[id]/edit`, `/me/posts` | `PATCH/DELETE /api/topics/[id]` | `src/modules/community/topics.ts` | `topics`, `revisions` | `topic.updated`, `topic.removed`, `topic.revision_submitted` | `VERIFIED`（注：撤回/隐藏未触发成长 XP 冲正见 `RC1-F011`） |
| **M4-06** 并发回复与固定楼号 | Q028 | `/t/[id]` (`ReplyComposerClient`) | `GET/POST /api/topics/[id]/comments`, `GET/PATCH/DELETE /api/comments/[id]` | `src/modules/community/comments.ts` | `comments`, `topics`, `revisions` | `comment.published`, `comment.pending_review`, `comment.withdrawn` | `BLOCKED_P0`（`RC1-F004` 无沙盒/禁言/评分/遥测；`RC1-F005` 无 Turnstile；`RC1-F010` 无强制重签拦截；`RC1-F011` 无回复/提及通知） |
| **M4-07** 采纳、热评与引用 | Q029 | `/t/[id]` (`AcceptAnswerButton`, `FloorPreviewLink`) | `POST /api/topics/[id]/accept`, `GET /api/topics/[id]/comments` | `src/modules/community/{topics,comments}.ts` | `topics`, `comments`, `reputation_events` | `topic.answer_accepted`, `topic.acceptance_cleared` | `PARTIAL_P1`（`RC1-F011` 无采纳通知与 `useful_answers` 任务事件；`RC1-F016` 热评阈值/条数写死） |
| **M4-08** 投票、收藏与打赏 | Q030 | `/t/[id]` (`ReactionActionBar`), `/bookmarks` | `PUT /api/reactions`, `PUT /api/bookmarks`, `POST /api/awards`, `GET /api/account/bookmarks` | `src/modules/wallet/service.ts` | `votes`, `bookmarks`, `wallets`, `transfers`, `entries`, `reputation_events` | `award.tipped` | `PARTIAL_P1`（`RC1-F011` 无收藏 `save_today` 任务、无获赞成熟 XP、无打赏通知） |
| **M4-09** 通知、关注和屏蔽 | Q031 | `/notifications`, `/following`, `/settings/notifications`, `/me/posts` | `/api/notifications/*`, `/api/account/{following,blocks,posts}` | `src/modules/notifications/service.ts` | `notifications`, `follows`, `blocks` | 互动站内通知与邮件 | `BLOCKED_P0`（`RC1-F011` 讨论主路径零写互动通知；`RC1-F007` 6 封通知/汇总邮件 0 触发） |
| **M4-10** 成长账本与个人等级 | Q055, X001–X004 | `/growth`, `/growth/history`, 首页 `MemberGrowthCard` | `GET /api/growth*`, `PUT /api/growth/visibility` | `src/modules/growth/{rules,service}.ts` | `growth_accounts`, `xp_entries`, `level_rules` | `level.changed`, `reward.reversed` | `BLOCKED_P0`（`RC1-F011` `processMaturedContributionEvents` & `reverseXpEntry` 0 调用） |
| **M4-11** 签到、月历与补签 | Q056, X005–X009 | `/check-in` (`CheckInCalendarClient`) | `GET/POST /api/check-ins`, `POST /api/check-ins/repair` | `src/modules/checkins/service.ts` | `checkins`, `xp_entries`, `growth_accounts` | `checkin.recorded` | `VERIFIED` |
| **M4-12** 任务中心及成就 | Q057, X010–X011 | `/tasks` (`TasksClient`) | `GET /api/tasks`, `POST /api/tasks/[id]/claim` | `src/modules/tasks/service.ts` | `task_definitions`, `task_instances`, `progress_events`, `badge_sources`, `user_badges` | `task.completed` | `BLOCKED_P0`（`RC1-F011` 4/6 种子任务永不触发；`RC1-F007` 无 `task_ready` 邮件；`RC1-F017` `progress_events` 0 读） |
| **M4-13** 榜单与隐私 | Q058, X012–X013 | `/rankings` | `GET /api/rankings`, `GET /api/rankings/me` | `src/modules/rankings/service.ts` | `rank_rows`, `growth_accounts`, `settings` | 定时刷新榜单 | `VERIFIED`（注：基线定时刷新依赖 P0-01） |
| **M4-14** 活动入口及发起 | Q059, X014 | `/giveaways`, `/giveaways/new`, `/giveaways/[id]`, `/me/giveaways` | `GET/POST /api/giveaways`, `GET/PATCH /api/giveaways/[id]`, `POST .../stock`, `POST .../submit` | `src/modules/giveaways/service.ts` | `giveaways`, `prize_units`, `topic_permissions` | `giveaway.submitted` | `BLOCKED_P0`（`RC1-F008` 未校 `features.giveaways`/`memberGiveaways`；`RC1-F015` 缺草稿编辑与数字码上传 UI） |
| **M4-15** 主题身份与楼主管理 | Q070, R001–R003 | `/t/[id]` (`RoleTag`, `TopicAuthorToolbar`) | `GET /api/topics/[id]/actions`, `GET /api/categories/[id]/moderators` | `src/modules/topic-roles/service.ts`, `authorize.ts` | `topics`, `moderator_scopes` | — | `PARTIAL_P1`（`RC1-F015` 前台无举报按钮违背 R003） |
| **M4-16** 推荐、追加与申请 | Q071, R004–R007 | `/t/[id]` (`TopicAuthorToolbar`), `/me/posts` | `POST /api/topics/[id]/updates`, `PUT .../recommend`, `POST .../requests`, `GET/DELETE /api/account/topic-requests*` | `src/modules/topic-roles/service.ts` | `topic_updates`, `topic_requests`, `topics` | `topic.updated_append`, `topic.recommended_changed`, `topic.request_submitted` | `PARTIAL_P1`（`RC1-F015` `/me/posts` 无我的申请列表与撤销 UI；`RC1-F016` `topicAuthor` 配置写死） |
| **M4-17** 四种参加方式与发起表单 | Q072, R008–R013 | `/giveaways/new`, `/giveaways/[id]` | `POST /api/giveaways/[id]/topic-permission`, `POST /api/giveaways/preview-policy` | `src/modules/giveaways/{entry-policy,service}.ts` | `giveaways`, `topic_permissions` | `giveaway.topic_permission_*` | `PARTIAL_P1`（`RC1-F007` 无 `topic_permission` 邮件；`RC1-F025` 未登记 `preview-policy`） |
| **M4-18** 回复报名和待审意图 | Q073, R014–R021 | `/t/[id]` (`GiveawayEntryCard`, `ReplyComposerClient`) | `POST/DELETE /api/giveaways/[id]/enter`, `GET .../participation`, `POST /api/topics/[id]/comments` | `src/modules/giveaways/{participation,comment-entry-hook}.ts` | `giveaway_entries`, `entry_intents`, `entry_events` | `giveaway.entered` | `BLOCKED_P0`（`RC1-F008` 报名未校验 `features.giveaways`；`RC1-F007` 无 `entry_status` 邮件） |

### M5 治理与后台（17 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M5-01** 分区权限与后台布局 | Q032 | `/admin/*` (28 页), `AdminShell` | `GET /api/admin/overview` | `src/modules/admin/{guard,overview}.ts`, `src/ui/admin/nav.ts` | `moderator_scopes`, `audit` | — | `VERIFIED` |
| **M5-02** 规则和沙盒 | Q033 | — | `POST /api/topics`, `POST /api/topics/[id]/comments` | `src/modules/moderation/{sandbox,scoring}.ts` | `risk_signals`, `users`, `cases` | — | `BLOCKED_P0`（`RC1-F004` 沙盒与四维评分主链路 0 接线；`RC1-F016` 阈值写死；`RC1-F017` `risk_signals` 0 读） |
| **M5-03** 编辑遥测与挑战 | Q034 | 编辑器 / 登录注册 | `/api/auth/*`, `/api/topics*` | `src/modules/moderation/turnstile.ts` | `risk_signals` | — | `BLOCKED_P0`（`RC1-F004` 遥测与阅读凭证 0 接线；`RC1-F005` Turnstile 前后端 0 接线） |
| **M5-04** 举报、折叠与裁决 | Q035 | `/admin/moderation`, `/admin/reports`, `/ruling` | `POST /api/reports`, `/api/admin/moderation/*`, `/api/admin/cases/*`, `GET /api/rulings` | `src/modules/moderation/cases.ts` | `reports`, `cases`, `rulings`, `restrictions`, `notifications` | `case.transferred` | `PARTIAL_P1`（`RC1-F015` 前台无举报按钮 & `/ruling` 未挂导航；`RC1-F007` 无 `moderation_notice` 邮件；`RC1-F017` 案件页缺 `risk_signals`） |
| **M5-05** 申诉与邀请复核 | Q036 | `/appeals`, `/appeals/[id]`, `/admin/appeals` | `/api/appeals*`, `/api/admin/appeals*` | `src/modules/moderation/{appeals,invite-review}.ts` | `appeals`, `cases`, `restrictions`, `redemptions`, `reputation_events` | — | `PARTIAL_P1`（`RC1-F013` 邀请冻结未挡发码；`RC1-F007` 无 `appeal_result`/`invite_penalty_warning` 邮件） |
| **M5-06** 成员、徽章、权限与审计 | Q037 | `/admin/users`, `/admin/users/[id]`, `/admin/badges`, `/admin/audit` | `/api/admin/users/*`, `/api/admin/badges*`, `/api/admin/audit` | `src/modules/admin/{users,taxonomy-admin,audit}.ts` | `users`, `badges`, `user_badges`, `badge_sources`, `restrictions`, `audit` | — | `VERIFIED` |
| **M5-07** 分类、标签、公告与邀请运营 | Q038 | `/admin/{categories,tags,announcements,invites}` | `/api/admin/{categories,tags,announcements,invites}/*` | `src/modules/admin/{taxonomy-admin,invites-admin}.ts` | `categories`, `tags`, `aliases`, `announcements`, `invites`, `waitlist` | `invite_sent`, `waitlist_approved/declined` | `VERIFIED` |
| **M5-08** 站点设置与集成控制台 | Q039 | `/admin/{settings,appearance,auth,storage}` | `/api/admin/settings`, `/api/admin/integrations/[service]*` | `src/modules/admin/integrations.ts`, `src/modules/site/*` | `settings`, `secrets`, `audit` | `settings.published` | `BLOCKED_P0`（`RC1-F009` `integration:*`/`secrets` 与运行时脱节；`RC1-F016` 改色与 11 分区不生效；`RC1-F020` 非 SMTP 假阳性测试） |
| **M5-09** 邮件后台与发送偏好 | Q040 | `/admin/smtp`, `/admin/mail`, `/settings/notifications` | `/api/admin/integrations/smtp*`, `/api/admin/mail/*` | `src/modules/admin/{integrations,mail-admin}.ts`, `src/modules/mail/*` | `mail_jobs`, `mail_logs`, `suppressions`, `secrets` | `mail.requested` | `BLOCKED_P0`（`RC1-F009` 后台 SMTP 密码不供业务队列读取；`RC1-F017` `suppressions` 0 写） |
| **M5-10** 成长与任务后台 | Q060, X015 | `/admin/{growth,tasks,rankings}` | `/api/admin/{growth,tasks,rankings}/*` | `src/modules/admin/growth-admin.ts` | `level_rules`, `settings`, `task_definitions`, `xp_entries`, `rank_rows` | `growth.rules.published` | `VERIFIED` |
| **M5-11** 活动审核与报名 | Q061, X016–X018 | `/admin/giveaways`, `/admin/giveaways/[id]` | `/api/admin/giveaways*`, `POST /api/giveaways/[id]/stock` | `src/modules/giveaway-ops/{review,stock}.ts` | `giveaways`, `prize_units`, `giveaway_entries` | `giveaway.approved` | `PARTIAL_P1`（`RC1-F007` 无 `giveaway_review`/`giveaway_cancelled` 邮件；`RC1-F008` 缺开关拦截） |
| **M5-12** 冻结与定时开奖 | Q062, X019–X021 | `/admin/giveaways/[id]` | `POST /api/admin/giveaways/[id]/retry`, `GET /api/giveaways/[id]/results` | `src/modules/giveaway-ops/{draw,worker-jobs}.ts` | `draws`, `draw_order`, `awards`, `prize_units` | 自动冻结开奖调度器 | `BLOCKED_P0`（`RC1-F001` 基线无定时开奖调度器，并行 P0-01 整改中） |
| **M5-13** 领奖、递补与履约 | Q063, X022–X025 | `/me/giveaways/[id]/claim`, `/admin/giveaways/[id]` | `/api/awards/[id]/{claim,decline,reveal}`, `/api/admin/awards/[id]/{address,deliver}` | `src/modules/giveaway-ops/fulfilment.ts` | `awards`, `fulfilments`, `prize_units`, `draw_order` | 过期递补与 30 日地址清理 | `PARTIAL_P1`（`RC1-F015` `/me/giveaways` 待领取未链接到 `/claim`；`RC1-F001` 基线缺递补与 30d 清理调度；`RC1-F016` 领奖天数/轮数写死） |
| **M5-14** 活动争议与邮件 | Q064, X026 | `/admin/giveaways/[id]` | `/api/admin/giveaways/[id]/review` | `src/modules/giveaway-ops/worker-jobs.ts` | `notifications`, `mail_jobs`, `preferences` | `award_offer`, `award_reminder` | `PARTIAL_P1`（`RC1-F007` 缺 `giveaway_review`/`giveaway_cancelled`/`award_delivery` 邮件触发） |
| **M5-15** 版主任命及任期 | Q074, R022–R024 | `/admin/moderators`, `/settings/moderation` | `/api/admin/moderators*`, `/api/account/moderation*` | `src/modules/moderators/scopes.ts` | `moderator_scopes`, `moderator_history` | `expireOverdueScopes` | `PARTIAL_P1`（`RC1-F021` `expireOverdueScopes` 0 调用未调度；`RC1-F007` 缺 `moderator_invite`/`moderator_scope_changed` 邮件；`RC1-F017` `moderator_history` 0 读） |
| **M5-16** 分区操作及回避 | Q075, R025–R028 | `/mod` (`ModWorkbenchClient`) | `/api/moderation/workbench`, `/api/admin/cases/[id]/{transfer,local-action}`, `/api/admin/topic-requests/[id]/resolve` | `src/modules/moderators/workbench.ts`, `src/modules/moderation/cases.ts` | `cases`, `restrictions`, `topic_requests`, `moderator_scopes` | — | `BLOCKED_P0`（`RC1-F004` 分区禁言 `assertNotMutedInCategory` 未接发帖/回帖导致 R026 实测穿透；`RC1-F007` 缺 `topic_request_result` 邮件） |
| **M5-17** 资格复核与快照 | Q076, R029–R032 | `/admin/giveaways/[id]` | `GET .../snapshots`, `POST .../review-entry` | `src/modules/giveaway-ops/snapshot.ts` | `giveaway_snapshots`, `giveaway_candidates`, `entry_events` | 自动截止快照 | `VERIFIED`（注：自动调度依赖 P0-01） |

### M6 检索、隐私与公开输出（10 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M6-01** 搜索和重建 | Q041 | `/search` | `GET /api/search` | `src/modules/search/*`, `src/cli/reindex.ts` | `topics`, `categories`, `tags` | Meilisearch 同步 | `PARTIAL_P1`（`RC1-F001` 基线增量索引未同步，并行 P0-01 整改中；`RC1-F020` 后台测试假阳性） |
| **M6-02** SEO、问答、分页与 sitemap | Q042 | `/`, `/c/[slug]`, `/t/[id]` | `/sitemap.xml` | `src/modules/seo/*` | `topics`, `categories`, `comments` | — | `VERIFIED` |
| **M6-03** MD、Feed、OG 与爬虫设置 | Q043 | `src/proxy.ts` | `/api/topics/[id]/md`, `/api/og/topic/[id]`, `/feed.xml`, `/robots.txt`, `/llms.txt` | `src/modules/seo/*` | `topics`, `settings(seo,site)` | — | `VERIFIED` |
| **M6-04** 法律、外链和 Cookie | Q044 | `/legal/[slug]`, `/about`, `/admin/legal` | `/api/legal/*`, `/api/preferences`, `/api/admin/legal/*` | `src/modules/privacy/{legal-admin,preferences}.ts` | `legal_documents`, `consents`, `preferences` | — | `BLOCKED_P0`（`RC1-F010` 强制重签未拦截写入且无前端 UI；`RC1-F015` `CookieConsentBanner` 未挂载；`RC1-F007` 无 `legal_update` 邮件） |
| **M6-05** 导出与隐私工单 | Q045 | `/settings/privacy`, `/settings/privacy/confirm`, `/admin/privacy` | `/api/account/export`, `/api/account/jobs/[id]*`, `/api/admin/privacy*` | `src/modules/privacy/export.ts` | `privacy_jobs`, `audit` | 导出打包与 24h 清理 | `PARTIAL_P1`（`RC1-F012` 缺 POST download 与 R 权限；`RC1-F013` cancel 缺 R；`RC1-F007` 缺 `export_ready` 邮件；`RC1-F022` HTTP 进程内 fire-and-forget） |
| **M6-06** 注销和备份删除重放 | Q046 | `/settings/privacy/confirm` | `/api/account/delete`, `/api/account/cancel-delete` | `src/modules/privacy/erasure.ts`, `src/cli/replay-deletions.ts` | `privacy_jobs`, `erasure_receipts`, `auth_challenges`, `users` | 7 日到期注销 | `BLOCKED_P0`（`RC1-F006` 不发 `closure` 邮件 + 撤销页强制登录死锁；`RC1-F016` 冷静期写死 7 天） |
| **M6-07** 独立外链提示页 | Q065, X027–X032 | `/jump`, `/jump/[ref]` | `POST /jump/[ref]/continue`, `POST /api/outbound/[ref]/report` | `src/modules/outbound/{classify,service}.ts` | `outbound_links`, `link_totals`, `reports` | 过期临时引用清理 | `VERIFIED`（注：P2 硬编码回退密钥见 `RC1-F023`） |
| **M6-08** 域名策略与站外举报 | Q066, X033–X035 | `/admin/links` | `/api/admin/links/*`, `/api/admin/outbound/inspect` | `src/modules/outbound/rules.ts` | `domain_rules`, `link_totals`, `reports`, `cases` | `domain.policy.changed`, `link.reported` | `PARTIAL_P1`（`RC1-F013` `/api/admin/links/reports` 放宽为 `mod:access` 偏离契约 `A`；`RC1-F016` `outbound.*` 常量写死） |
| **M6-09** 隐私和新模块导出 | Q067, X036 | `/settings/privacy/confirm` | `/api/account/export` | `src/modules/privacy/{export,erasure}.ts` | `growth_accounts`, `checkins`, `giveaway_entries`, `fulfilments` | 30 日地址清理 | `PARTIAL_P1`（同 `RC1-F006`, `RC1-F012`） |
| **M6-10** 公开身份、通知和隐私 | Q077, R033–R035 | `/giveaways/[id]`, `/settings/privacy/confirm` | `/api/giveaways/[id]/results`, `/api/account/export` | `src/modules/giveaways/service.ts`, `src/modules/privacy/*` | `giveaways`, `giveaway_entries`, `comments` | — | `VERIFIED` |

### M7 运维与恢复（5 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M7-01** 备份、恢复和告警 | Q047 | — | — | `ops/backup/*`, `ops/restore/*` | 全库 85 表 | SHA-256 清单与 RPO/RTO | `VERIFIED` |
| **M7-02** 受控升级器与清单 | Q048 | `/admin/upgrade` | `GET /api/admin/upgrade`, `POST /api/admin/upgrade/check` | `updater/*`, `src/modules/releases/*` | `releases`, `release_events` | `updater:build` | `BLOCKED_P0`（`RC1-F002` 基线空 hook 已由 #142 修复进程侧；`RC1-F003` 容器缺 updater 阶段与网络不通） |
| **M7-03** 切换回退与进度 | Q049 | `/admin/upgrade` (`UpgradeView`) | `/api/admin/upgrade/{apply,rollback,stream}` | `updater/{state-machine,executors,server}.ts`, `src/modules/releases/service.ts` | `releases`, `release_events`, `audit` | SSE `Last-Event-ID` | `BLOCKED_P0`（`RC1-F003` Web 维护态未联动标志文件且容器隔离不通；`RC1-F007` 无 `system_upgrade_report` 邮件；`RC1-F016` 未校 `features.onlineUpgrade`） |
| **M7-04** 故障演练与运维文档 | Q050 | — | `/api/healthz`, `/api/readyz` | `ops/runbooks/*` (5 份) | — | 降级矩阵 | `VERIFIED`（注：CI 缺集成演练见 `RC1-F019`） |
| **M7-05** 新作业与灾备 | Q068, X037 | — | — | `src/cli/reconcile.ts`, `src/modules/releases/reconcile.ts` | `entries`, `xp_entries`, `checkins`, `awards`, `settings` | 冻结 `features.giveaways=false` | `BLOCKED_P0`（`RC1-F008` 对账冻结后报名接口仍不读 `features.giveaways` 导致冻结被穿透） |

### M8 交付与真实联调（5 项）
| 工作包 | QA | 页面 / 入口 | API / 路由 | 核心服务 | 数据库表 | 异步 / 运维 | 实际状态与 Finding |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **M8-01** 全栈构建及权限回归 | Q051 | — | 全量 210 ops | `tests/unit/*`, `tests/integration/*` | — | `.github/workflows/ci.yml` | `PARTIAL_P1`（`RC1-F019` CI 缺契约/Worker/Updater/集成测试/容器构建；`RC1-F012` 缺 POST download） |
| **M8-02** 浏览器与设计回归 | Q052 | 17 条核心路由 | — | `tests/e2e/*` | — | Playwright 3 引擎 | `PARTIAL_P1`（仅覆盖静态展示与少量表单，未覆盖退出登录、举报、注销撤销、条款重签、抽奖入库、发帖风控等缺口） |
| **M8-03** 正式集成验证 | Q053 | — | — | `qa/provider-matrix.csv` | — | 外部真实凭据 | `PENDING_EXTERNAL`（外加代码自身缺口：`RC1-F005` Turnstile 0 接入、`RC1-F009` 后台配置脱节与 OAuth 缺开关校验、`RC1-F020` 非 SMTP 假测试） |
| **M8-05** 新增模块端到端回归 | Q069, X038 | `/jump/[ref]`, `/check-in`, `/me/giveaways/[id]/claim` | — | `tests/e2e/02-responsive-x038.spec.ts` | — | Playwright 320px/键盘 | `PARTIAL_P1`（X038 320px/键盘已覆盖，但 `extended.csv` 与 `roles-draw.csv` 后端主链存在 `RC1-F004`/`F008`/`F011`/`F015`/`F021` 缺口） |
| **M8-04** 发布评审与移交 | Q054 | — | — | `STATUS.md`, `qa/*` | — | — | `BLOCKED_P0`（前序签核未发现 11 P0 / 11 P1，需整改并重签） |

---

## 二、85 张数据库表全量核查汇总

- **结构一致性**：`src/db/schema/*.ts`（85 张） = `drizzle/0000_init.sql`（85 张） = `contracts/data-dictionary.csv`（85 张 / 909 列），**表名与字段名零偏差**。
- **约束与触发器**：单列/复合/延迟循环外键、CHECK 约束、部分唯一索引、8 个业务触发器（楼层不可改、单帖≤3 标签、双分录延迟检验、禁自邀、抽奖/意图/候选一致性、多态目标存在性）及 10 张不可变表 `openforum_app` 防改删权限（`ops/db/roles.sql`）均完整。
- **业务读写覆盖**：
  - **正常读写闭环（81 张）**：全部具备真实业务 `SELECT` 与 `INSERT/UPDATE/DELETE`。
  - **只读零写（1 张）**：`suppressions`（`mail/queue.ts` 与 `mail-admin.ts` 仅读取，全仓无写入 → `RC1-F017`）。
  - **只写零读（3 张）**：`moderator_history`（仅 `moderators/scopes.ts` 写）、`progress_events`（仅 `tasks/service.ts` 写）、`risk_signals`（仅 `moderation/scoring.ts` 写，且 `scoring.ts` 本身 0 调用 → `RC1-F004`, `RC1-F017`）。
  - **仅管理端自读写未供运行时消费（1 张）**：`secrets`（仅 `admin/integrations.ts` 读写用于测邮，运行时适配器均不读 → `RC1-F009`）。

---

## 三、210 个 OpenAPI 操作全量核查汇总

- **路由覆盖**：209 / 210 个操作已实现对应 HTTP 方法处理函数；**缺失 1 个**：`POST /api/account/jobs/{id}/download`（`src/app/api/account/jobs/[id]/download/route.ts` 仅实现 `GET` → `RC1-F012`）。
- **未登记于 OpenAPI 的额外路由（7 个）**：
  - 预期非 API 公开/退出路由（6 个）：`POST /jump/[ref]/continue`、`/feed.xml`、`/llms.txt`、`/robots.txt`、`/site.webmanifest`、`/sitemap.xml`。
  - 未登记 API 路由（1 个）：`POST /api/giveaways/preview-policy`（→ `RC1-F025`）。
- **空实现 / 固定成功响应**：除探针 `GET /api/healthz` 外，**0 个空壳或固定成功响应路由**，0 处生产路径混入 mock/stub/fixture（注：非 SMTP 集成测试按钮为假阳性环境变量检测，见 `RC1-F020`）。
- **权限与安全守卫核查**：
  - 全部 `/api/admin/**` 写接口均接入了 `requireAdminMfa` / `assertAuthorized` 与 CSRF；
  - 发现 **5 处权限/安全缺陷**：`POST /api/account/jobs/{id}/download` 缺 POST+R+CSRF（`RC1-F012`）、`POST /api/account/jobs/{id}/cancel` 缺 R（`RC1-F013`）、`GET /api/admin/links/reports` 放宽为 `mod:access`（`RC1-F013`）、`POST /api/uploads` 未拦普通用户 `purpose="brand"`（`RC1-F013`）、`PUT /api/preferences` 仅检 Origin 缺双提交 CSRF（`RC1-F023`）。
- **前端调用入口缺失（真实缺交互 UI 的写/查接口）**：
  - 35 个无前端 `fetch` 字符串的 OpenAPI 操作中，25 个属于正常 SSR 直读/探针/OAuth 回调/邮件一步退订，其余 **10 个属于缺失前端交互 UI**：`POST /api/auth/logout`、`POST /api/reports`、`POST /api/legal/consent`、`PATCH /api/giveaways/{id}`、`POST /api/giveaways/{id}/stock`、`GET /api/account/topic-requests`、`DELETE /api/account/topic-requests/{id}`、`GET /api/admin/giveaways/{id}/snapshots`、`POST /api/account/jobs/{id}/download`（误用 GET）、以及 `/me/giveaways` 漏链 `/me/giveaways/[id]/claim`（→ `RC1-F015`, `RC1-F012`）。

---

## 四、41 封邮件模板全量触发与偏好抑制统计

| 分类 | 数量 | 模板清单 | 偏好抑制与现状 |
| --- | ---: | --- | --- |
| **直发模板（`optional: false`）** | 2 | `site_claim`, `smtp_test` | 事务/测邮直调 `adapter.send`（强制类无需抑制） |
| **HEAD 已入队 `enqueueMailJob`（`optional: false`）** | 14 | `verify_email`, `existing_login`, `reset_password`, `provider_hint`, `setup_password`, `change_email`, `change_warning`, `security_changed`, `welcome`, `welcome_seed`, `invite_sent`, `waitlist_verify`, `waitlist_approved`, `waitlist_declined` | 强制安全/账户类；需依赖 Worker 消费且读取 `/admin/smtp` 配置（`RC1-F001`, `RC1-F009`） |
| **HEAD 已入队 `enqueueMailJob`（`optional: true`）** | 1 | `award_reminder` | `giveaway-ops/worker-jobs.ts:126` 已检偏好 + `processMailJob` 发送前重查偏好抑制 |
| **并行 Worker 新增入队（`optional: true`）** | 2 | `level_up`, `award_offer` | `worker/jobs/{growth,giveaway}.ts` 已调 `isTemplateAllowedByPrefs` + `enqueueMailJob` |
| **零业务触发（`optional: false` · 阻断）** | **9** | `moderation_notice`, `appeal_result`, `invite_penalty_warning`, `export_ready`, `closure`, `legal_update`, `system_upgrade_report`, `moderator_invite`, `moderator_scope_changed` | 全仓除 `MailView.tsx` 预览外零触发（`RC1-F006`, `RC1-F007`） |
| **零业务触发（`optional: true` · 阻断）** | **13** | `notification_reply`, `notification_mention`, `notification_accepted`, `notification_featured`, `notification_subscribed`, `digest`, `task_ready`, `giveaway_review`, `giveaway_cancelled`, `award_delivery`, `topic_request_result`, `entry_status`, `topic_permission` | 全仓除 `MailView.tsx` 预览外零触发（`RC1-F007`, `RC1-F021`） |

---

## 五、16 个 `settings` 配置分区运行时生效核查表

| # | 分区 | 子项数 | 运行时真实生效状态 | 已生效字段 | 写死常量 / 不生效字段（及对应 Finding） |
| ---: | --- | ---: | :---: | --- | --- |
| 1 | `site` | 9 | **大部分生效** | `name`, `shortName`, `description`, `timezone`, `public`, `contactEmail`, `icp`, `policeRecord` | `locale` 未注入 `<html lang>`；`public=true` 缺主体阻断（`RC1-F010`, `RC1-F016`） |
| 2 | `brand` | 9 | **部分生效（核心外观失效）** | `logoId`, `darkLogoId`, `iconId`（仅顶栏 `SiteBrand`） | `theme`, `accent`, `fontSize`, `width`, `leftNav`, `ogId` 及 `layout.tsx` favicon 全部不生效（`RC1-F016`） |
| 3 | `registration` | 8 | **大部分生效** | `enabled`, `mode`, `githubVeteran`, `minDays`, `minPublicRepos`, `pendingMinutes` | `monthlyInvites`, `inviteDays` 在 `invites/service.ts` 使用硬编码默认常量 `3`/`7`（`RC1-F016`） |
| 4 | `seed` | 5 | **完整生效** | `enabled`, `launchAt`, `windowDays`, `badge`, `label`（`registration.ts` 读取） | 无 |
| 5 | `features` | 16 | **部分生效（高危开关失效）** | `meilisearch`, `growth`, `checkin`, `repair`, `tasks`, `rankings`, `physicalPrizes` | `giveaways`, `memberGiveaways`（`RC1-F008`）；`google`, `github`, `oneTap` 服务端未拦截（`RC1-F009`）；`turnstile`（`RC1-F005`）；`editorTelemetry`, `onlineUpgrade` 0 读取（`RC1-F016`） |
| 6 | `community` | 7 | **全部写死（0 生效）** | 无（仅在 `policy.ts` 投影给前端 DTO，服务端业务不读） | `topicsPerPage=35`, `repliesPerPage=30`, `maxTags=3`, `hotThreshold=5`, `hotLimit=3`, `maxImageBytes=5MiB`, `maxPinCount=3` 全部写死常量（`RC1-F016`） |
| 7 | `moderation` | 9 | **全部写死（0 生效）** | 无 | `sandboxDays=7`, `requiredLikes=3`, `topicCooldownSeconds=1800`, `replyCooldownSeconds=180`, `dailyReplies=10`, `foldMinReports=3`, `trustedReputation=100`, `reviewAbove=75`, `inspectFrom=40`（`RC1-F004`, `RC1-F016`） |
| 8 | `seo` | 5 | **完整生效** | `searchBots`, `trainingBots`, `blockedDomains`（只读并入）, `markdown`, `feed` | 无 |
| 9 | `privacy` | 4 | **全部写死（0 生效）** | 无 | `optionalDefault`, `deletionGraceDays=7`, `exportHours=24`, `languages` 全部写死（`RC1-F016`） |
| 10 | `mail` | 5 | **部分生效** | `fromNameOverride`, `fromEmail`, `replyTo`（经 `integration:smtp` 测邮路径，Worker 未接） | `digestHour=9`, `interactionDefault="off"` 全仓 0 读取（`RC1-F016`, `RC1-F021`） |
| 11 | `growth` | 6 | **完整生效** | `levels`, `events`, `repair`, `showLevel`, `joinRanking`, `rankRefreshMinutes` | 注：自然贡献事件未结算见 `RC1-F011` |
| 12 | `taskSeeds` | 6 项数组 | **仅初始化种子生效** | `src/db/seed.ts` 初始化 `task_definitions` | 运行时由 `task_definitions` 表接管（符合预期，4/6 任务无触发见 `RC1-F011`） |
| 13 | `giveaways` | 15 | **几乎全部写死** | 仅活动实例级 `allowOp`/`resultVisibility`/`minChars` | `minHostLevel=3`, `minHostDays=30`, `maxEntries=10000`, `maxUnits=100`, `maxPrizeKinds=10`, `claimDays=7`, `maxReplacementRounds=2`, `entryCost`, `entriesPerUser`, `entryModes`, `defaultLinkedMode`, `requireExplicitConsent` 未从 `settings.giveaways` 读取（`RC1-F016`） |
| 14 | `outbound` | 6 | **全部写死（0 生效）** | `mode="confirm"` 与 `allowAutomaticRedirect=false` 在代码中恒定执行 | `maxUrlBytes=2048`, `challengeSeconds=300`, `legacyRefSeconds=600`, `reportRetentionDays=30` 均写死常量（`RC1-F016`） |
| 15 | `moderators` | 6 | **全部写死（0 生效）** | 无 | `defaultTermDays=90`, `invitationDays=7`, `basePermissions`, `optionalPermissions`, `muteHours`, `maxPinDays=7` 均写死常量（`RC1-F016`） |
| 16 | `topicAuthor` | 3 | **全部写死（0 生效）** | 无 | `maxUpdatesPerDay=3`, `maxUpdateChars=1000`, `maxRecommendations=1` 均写死常量（`RC1-F016`） |
