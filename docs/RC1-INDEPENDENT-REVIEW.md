# OpenForum RC.1 独立深度代码审阅报告

- **审阅结论**：**NO-GO（当前基线 `d6b1574` 尚不具备 RC.1 候选发布条件）**
- **审阅原则**：不采信任何前序 `PASS` 报告、`STATUS.md` 签收记录或 `qa/*.csv` 勾选项，逐项以源码静态追踪 + 人工逐行核验为唯一事实源。
- **并行整改背景说明**：审计期间主控已并行启动 `P0-01`（`worker-integrator`，整改 Worker 空消费者与调度器）与 `P0-02`（`updater-integrator`，#142 已完成独立 Updater 进程侧改造）。本报告聚焦**基线全局真实质量与上述两项之外被前序 PASS 掩盖的全部真实阻断缺口**。

---

## 一、核心审计结论摘要

前序 Wave 0–8 在**数据模型、基础安全底座、契约校验与界面视觉打磨**上完成度很高：
- **数据库模型扎实**：85 张逻辑表、909 列与 `contracts/data-dictionary.csv` 零偏差；外键（含同帖/同场复合外键与循环延迟外键）、CHECK、部分唯一索引、双分录延迟约束触发器、不可变表角色权限（`ops/db/roles.sql`）均真实落地。
- **路由鉴权与防重放骨架严谨**：209/210 个 OpenAPI 操作存在对应 `route.ts` 处理函数，全部 `/api/admin/**` 写接口均接入了 `requireAdminMfa` 与 CSRF 校验；密码 scrypt、AES-256-GCM 信封加密、HMAC 升级器鉴权、离线 Ed25519 验签、外链 SSRF/IDN 分类逻辑编写规范。

然而，独立深审揭示了一个**系统性结构缺陷——“模块孤岛化与主链路断接”**：
许多复杂子系统（沙盒限频、分区禁言、四维评分、SimHash 查重、Turnstile、法律主体校验、强制条款重签、成长 24h 成熟结算、任务事件、22 封邮件模板、后台集成密钥与 11 个配置分区）在各自目录中写完了函数且单测全绿，但**从未接入真实 HTTP 主干链路、前端交互入口或容器运行入口**。

全仓共查实 **26 条真实缺陷**（**11 条 P0 / 11 条 P1 / 4 条 P2**，详证见 [RC1-FINDINGS.md](file:///d:/Project/www.hellopit.com/docs/RC1-FINDINGS.md)）。

---

## 二、核心风险 Top 10 排行

| 排名 | 缺陷编号 | 级别 | 核心风险概述 | 业务/安全后果 |
| ---: | --- | :---: | --- | --- |
| 1 | `RC1-F004` | **P0** | 发帖/回帖主链路未接入分区禁言、新人沙盒、四维评分与遥测 | 被禁言用户照常发帖回帖，灌水/模板文不触发待审，反垃圾防线形同虚设 |
| 2 | `RC1-F006` | **P0** | 账号注销不发 `closure` 邮件 + 撤销页强制登录重定向 | 用户一旦申请注销即会话吊销且无令牌、无入口，7 日冷静期 100% 无法撤销 |
| 3 | `RC1-F003` | **P0** | `Dockerfile` Worker 入口错误、缺 Updater 目标、容器网络不通、维护态未联动 | 容器化部署下 Worker 崩溃循环、Updater 无法运行且 Web 连不上、维护态不生效 |
| 4 | `RC1-F008` | **P0** | `features.giveaways` / `memberGiveaways` 开关未在发起与报名拦截 | 未授权开放生产抽奖或灾备对账冻结时仍可发起会员抽奖并提交真实报名 |
| 5 | `RC1-F009` | **P0** | 后台 `secrets`/`integration:*` 与运行时适配器脱节 + OAuth 路由不验功能开关 | `/admin/smtp` 改密业务发信不生效；关掉 Google/GitHub/One Tap 开关仍可直调接口绕过 |
| 6 | `RC1-F007` | **P0** | 41 封邮件模板中 22 封（含 9 封强制系统邮件）全仓零业务触发 | 治理裁决、申诉结果、版主任命、注销撤销、数据导出、条款变更、升级报告均无邮件 |
| 7 | `RC1-F010` | **P0** | 站点公开前缺主体阻断未接入 + 法律强制重签未拦截写入 | 缺运营主体/缺条款可直接公开站点；重大条款更新后老用户无需重签照常写入 |
| 8 | `RC1-F005` | **P0** | Cloudflare Turnstile 服务端与前端 0 处接入 | 认证与发帖入口收到 `turnstile` 字段直接丢弃，人机防刷完全空转 |
| 9 | `RC1-F011` | **P0** | 成长自然贡献 XP 永不结算/冲正、4/6 种子任务永不触发、讨论站内通知未接入 | 社区发帖/获赞/采纳/打赏既无成长激励与任务推进，也无回复/`@提及`/采纳站内通知 |
| 10 | `RC1-F015` + `RC1-F016` | **P1** | 前台缺退出/举报/抽奖入库与编辑/领奖直达/Cookie 横幅 + 11/16 配置分区写死 | 真实用户无法在前台退出登录、举报帖子、上传数字码抽奖、修改颜色/分页/冷却等配置不生效 |

> 注：主控已知 `P0-01`（`RC1-F001` Worker 空消费者）与 `P0-02`（`RC1-F002` Updater 空 hook）已纳入并行修复，本 Top 10 重点列出除该两项基础修复之外仍阻断 RC.1 的最高危问题。

---

## 三、不可直接采信的前序 PASS 结论清单

下表逐条列出 `qa/cases.csv`、`qa/extended.csv`、`qa/roles-draw.csv` 与 `STATUS.md` 中**原标 `PASS` 但经源码核实存在主链路断裂或未真实覆盖**的条目（均应回退为 `FAIL` 或 `PARTIAL` 直至整改复测通过）：

| 前序编号 | 原标状态 | 不可采信的源码实证原因 | 对应缺陷 |
| --- | :---: | --- | --- |
| `Q004` / `M0-04` | PASS | `Dockerfile` Worker 入口路径写错（`dist/worker/worker/main.js`）、缺 `updater` 阶段、`compose.yaml` `web` 与 `updater` 网络隔离不通、固定容器名/卷名破坏隔离复现 | `RC1-F003`, `RC1-F018` |
| `Q008` / `M1-04` | PASS | 基线 Worker 消费者全空且无消费者静默 `done`，从未端到端验证真实业务事件消费 | `RC1-F001` |
| `Q012` / `M2-03` | PASS | 41 封模板仅测了离线渲染，22 封无业务触发点；`suppressions` 表零写入（硬退信 5xx 不入抑制名单）；Worker 不读 `/admin/smtp` DB 配置 | `RC1-F007`, `RC1-F009`, `RC1-F017` |
| `Q013` / `M2-04` | PASS | `validateLegalPublicationReadiness` 全仓 0 调用，`PUT /api/admin/settings` 发布 `site.public=true` 不校验运营主体与必选法律文档 | `RC1-F010` |
| `Q016` / `M3-02` | PASS | 全站前台零「退出登录」按钮（`POST /api/auth/logout` 前端 0 调用）；注册/登录接口丢弃 `turnstile` 字段 | `RC1-F015`, `RC1-F005` |
| `Q018`–`Q020` / `M3-04`–`06` | PASS | OAuth/One Tap 路由未校验 `features.google`/`github`/`oneTap` 开关，关闭开关后仍可直调绕过 | `RC1-F009` |
| `Q025` / `M4-03` | PASS | 锁帖（`status='locked'`）后主题及评论配图全站 404；普通用户可传 `purpose="brand"`；孤儿清理在基线未挂调度器 | `RC1-F014`, `RC1-F013`, `RC1-F001` |
| `Q031` / `M4-09` | PASS | 回复/`@提及`/采纳/精华/订阅/打赏主路径均未触发 `enqueueNotification` 与可选通知邮件 | `RC1-F011`, `RC1-F007` |
| `Q033`–`Q034` / `M5-02`–`03` | PASS | 新人沙盒限频、四维评分、SimHash 查重、Turnstile、编辑遥测全部仅存在于孤立单测，`createTopic`/`createComment` 零调用 | `RC1-F004`, `RC1-F005` |
| `Q035` / `M5-04` | PASS | 前台主题与回复页无「举报」按钮（`POST /api/reports` 前端 0 调用）；裁决完成不发 `moderation_notice` 邮件；案件页不展示 `risk_signals` | `RC1-F015`, `RC1-F007`, `RC1-F017` |
| `Q036` / `M5-05` | PASS | 邀请冻结处罚（`hasActiveInviteFreeze`）未接入 `createPersonalInvite`；申诉完成不发 `appeal_result`/`invite_penalty_warning` 邮件 | `RC1-F013`, `RC1-F007` |
| `Q039` / `M5-08` | PASS | 改强调色（`brand.accent`）、默认主题/字号/宽度/图标在 `RootLayout` 未同步生效；11/16 配置分区写死常量；非 SMTP 集成测试为假阳性 | `RC1-F016`, `RC1-F009`, `RC1-F020` |
| `Q040` / `M5-09` | PASS | `/admin/smtp` 密文配置仅测邮按钮读取，业务发信 Worker 不读 `secrets`；`suppressions` 表零写入 | `RC1-F009`, `RC1-F017` |
| `Q044` / `M6-04` | PASS | `getPendingMandatoryConsents` 0 调用（强制重签未挡写入，无前端重签 UI）；`CookieConsentBanner` 未挂载到页面；条款发布不发 `legal_update` 邮件 | `RC1-F010`, `RC1-F015`, `RC1-F007` |
| `Q045` / `M6-05` | PASS | 导出下载路由缺失 OpenAPI 规定的 `POST` 方法且无近期再认证与 CSRF；导出不发 `export_ready` 邮件；Web 进程 fire-and-forget 执行无恢复 | `RC1-F012`, `RC1-F007`, `RC1-F022` |
| `Q046` / `M6-06` | PASS | 注销不发 `closure` 邮件 + `/settings/privacy/confirm` 强制登录重定向导致冷静期撤销 100% 死锁（前序测试通过直调内部函数拿返回值绕过） | `RC1-F006` |
| `Q048`–`Q049` / `M7-02`–`03` | PASS | 基线 Updater 空 hook 假成功（#142 已修进程侧），但容器目标/网络/维护态联动仍断链，`features.onlineUpgrade` 未校验，无 `system_upgrade_report` 邮件 | `RC1-F002`, `RC1-F003`, `RC1-F007` |
| `Q051` / `M8-01` | PASS | CI 未跑 `verify:contracts`/`worker:build`/`updater:build`/`test:integration`/`docker build`；OpenAPI 缺 `POST /api/account/jobs/{id}/download` | `RC1-F019`, `RC1-F012` |
| `Q055`, `Q057`, `X001`–`X003` | PASS | 成长自然贡献 24h 成熟结算与冲正（`processMaturedContributionEvents`/`reverseXpEntry`）0 调用；4/6 默认种子任务永不触发 | `RC1-F011`, `RC1-F021` |
| `Q059`, `Q061`–`Q064`, `X019`–`X026` | PASS | `features.giveaways`/`memberGiveaways` 开关未拦截；前台缺编辑草稿/数字码入库/待领奖直达入口；基线无自动开奖/递补调度器；缺 `giveaway_review`/`giveaway_cancelled`/`award_delivery` 邮件 | `RC1-F008`, `RC1-F015`, `RC1-F001`, `RC1-F007` |
| `Q068`, `X037` / `M7-05` | PASS | 对账冻结只写 `features.giveaways=false`，但报名/发起接口不读 `features.giveaways`，冻结期间仍可继续报名 | `RC1-F008` |
| `Q071`, `R003`, `R023`, `R026` | PASS | `R003` 前台无举报按钮；`R023` `expireOverdueScopes` 未挂调度器；`R026` `assertNotMutedInCategory` 未接发帖/回帖；`/me/posts` 无主题申请撤销 UI | `RC1-F015`, `RC1-F021`, `RC1-F004` |
| `Q054` / `M8-04` | PASS | 终审未发现上述 11 条 P0 与 11 条 P1，发布签核结论失效 | 全部 |

---

## 四、第三方适配器边界独立核查（7 大集成）

严格区分**外部缺凭据（`PENDING_REAL_CREDENTIALS`）**与**代码自身缺口（已单列 Finding）**：

| 集成 | 适配器代码位置 | 真实接入逻辑核查 | 禁用与降级逻辑 | 审计发现的代码缺口（非缺凭据） | 外部联调状态 |
| --- | --- | --- | --- | --- | --- |
| **Google OAuth** | `src/modules/identity/google.ts` | 完整实现 PKCE S256、`state`/`nonce` 绑定、Token 交换（不落库 `access_token`）、`jose` RS256 JWKS 验签、`hd`/非 Gmail 补验 | 缺 env 抛 503 `DEPENDENCY_UNAVAILABLE`；取消回调安全清理挑战 | **代码缺口**：① 路由未校验 `features.google` 开关；② 只读 env 不读后台 `integration:google`；③ 后台测试连接为假阳性（`RC1-F009`, `RC1-F020`） | `PENDING_REAL_CREDENTIALS` |
| **GitHub OAuth** | `src/modules/identity/github.ts` | 完整实现 PKCE S256、`/user` + 分页 `/user/emails` 查 `verified && primary`、不落库 token、`hybrid` 老号豁免评估 | 缺 env 抛 503；无核验主邮走站内补邮挑战 | **代码缺口**：① 路由未校验 `features.github` 开关；② 只读 env；③ 后台测试连接为假阳性（`RC1-F009`, `RC1-F020`） | `PENDING_REAL_CREDENTIALS` |
| **Google One Tap** | `src/modules/identity/onetap.ts`, `src/ui/auth/GoogleOneTap.tsx` | 完整实现 5m 绑定浏览器挑战、RS256 JWKS + `nonce` 常量时间比对、原子防重放消费、前端退出冷却回退 | 缺 env 抛 503；前端无 clientId 静默跳过不阻常规登录 | **代码缺口**：`/api/auth/google/{challenge,onetap}` 未校验 `features.oneTap` 开关（`RC1-F009`） | `PENDING_REAL_CREDENTIALS` |
| **SMTP** | `src/modules/mail/{smtp,queue,render,unsubscribe}.ts` | 完整实现 Nodemailer 投递、严格 TLS 策略、IPv4/IPv6/NAT64 SSRF + DNS Rebinding 防护、4 阶梯退避、`unknown` 断线保护、发信前重查偏好抑制 | 临时 4xx 退避重试、永久 5xx 转 `failed`、清密文 | **代码缺口**：① `Worker` 仅读 `BOOTSTRAP_SMTP_URL` 不读 `/admin/smtp` DB 配置；② 5xx 硬退信未写 `suppressions` 表；③ 22 封邮件模板无上游触发（`RC1-F009`, `RC1-F017`, `RC1-F007`） | `PENDING_REAL_CREDENTIALS`（本地 Mailpit 可测） |
| **Turnstile** | `src/modules/moderation/turnstile.ts` | 完整实现 Cloudflare Siteverify POST 校验 `success`/`hostname`/`action` 与 4s 超时转 `manual_queue` 降级 | 缺密钥或超时返回 `manual_queue` | **代码缺口（阻断）**：服务端全仓 **0 处调用**，前端无任何 Turnstile Widget 组件（`RC1-F005`） | `CODE_GAP_BLOCKED` + `PENDING_REAL_CREDENTIALS` |
| **S3 / R2** | `src/modules/media/storage.ts` | 完整实现 `@aws-sdk/client-s3` 私有桶 Put/Get/Delete（无 public ACL、`private, no-store`）、路径穿越校验、Sharp 去 EXIF 重编码 | `STORAGE_DRIVER=local` 安全本地存储；404/NoSuchKey 返回 null | **代码缺口**：① 锁帖导致主题与回复配图 404；② 普通用户可传 `purpose="brand"`；③ 后台测试连接为假阳性未做 `HeadBucket`（`RC1-F014`, `RC1-F013`, `RC1-F020`） | `PENDING_REAL_CREDENTIALS` |
| **Meilisearch** | `src/modules/search/{meili,pg-fallback,service}.ts` | 完整实现仅返 `id` 经 PG 二次复核 `PublicTopic`、250ms 硬超时、3 次失败 15s 熔断降级 PG、临时索引 + 追增量 + 原子 `swapIndexes` | 超时/熔断/关开关自动降级 PG 分页检索 | **代码缺口**：① 基线 Worker 未同步增量索引（由 P0-01 整改中）；② 后台测试连接仅查 env 未探 `/health`（`RC1-F001`, `RC1-F020`） | 本地容器可测（代码缺口待闭环） |

---

## 五、RC.1 发布前整改优先级路线图

1. **第一批次（安全与数据完整性阻断 P0）**：
   - 修复 `RC1-F006`（注销发 `closure` 邮件 + 撤销页允许匿名访问解析 `#token`）；
   - 修复 `RC1-F008`（强制校验 `features.giveaways` / `features.memberGiveaways`）；
   - 修复 `RC1-F009`（导出统一 SMTP 配置解析供 Worker 读取、打通 `integration:*` 与 `features.*`、OAuth/One Tap 强制校验功能开关）；
   - 修复 `RC1-F010`（`site.public=true` 校验 `validateLegalPublicationReadiness`；写入路径接入 `getPendingMandatoryConsents` + 前端重签弹窗）；
   - 修复 `RC1-F012` / `RC1-F013` / `RC1-F014`（导出下载改 POST+R、补齐 4 处权限守卫、修复锁帖配图 404）。
2. **第二批次（主链路业务闭环 P0 + 容器 CI）**：
   - 修复 `RC1-F004` / `RC1-F005`（发帖/回帖接入分区禁言、新人沙盒、四维风控评分、遥测与前后端 Turnstile）；
   - 修复 `RC1-F011` / `RC1-F007` / `RC1-F021` / `RC1-F022`（成长 24h 成熟与冲正、4 种子任务事件、讨论站内通知、9 封强制+13 封可选邮件触发、版主到期清理调度、导出转 Worker）；
   - 修复 `RC1-F003` / `RC1-F018` / `RC1-F019`（修复 `Dockerfile` 三目标构建、`compose.yaml` 网络与可隔离命名/端口、维护态联动、CI 全链门禁）。
3. **第三批次（完整体验与配置生效 P1/P2）**：
   - 修复 `RC1-F015`（补齐退出登录、举报、抽奖草稿编辑与数字码入库、待领奖直达、主题申请管理、Cookie 横幅与 `/ruling` 导航）；
   - 修复 `RC1-F016` / `RC1-F017` / `RC1-F020`（11 个配置分区改读 DB、硬退信写 `suppressions`、后台展示 `risk_signals`/`moderator_history`、真实连通性探针）；
   - 清理 `RC1-F023`–`RC1-F026`，随后在**全新干净隔离 Compose 环境**中执行全链路真实容器 + 浏览器 E2E 复验。
