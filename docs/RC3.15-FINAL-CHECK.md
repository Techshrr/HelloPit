# OpenForum v1.2 RC.3.15 最终定向验收整改报告

- **执行分支**：`fix/rc22-ci-brand`
- **整改起点基线**：`a407202cd16bbfba4d074fc0bcac1771342c176d`（GitHub Actions #7 `https://github.com/Techshrr/HelloPit/actions/runs/52528489526` 4/4 Job 全绿）
- **整改范围**：严格限定为 RC.3.15 四项定向验收整改（抽奖领奖误判修复与全闭环验证、Chromium/Firefox/WebKit 三引擎独立回归、过期验收截图刷新与脱敏、Impeccable 项目级配置检查及持续测试纳入），未扩大功能范围，未做无关重构。

---

## 一、抽奖领奖测试误判根因修复与真实生产缺陷闭环

### 1.1 根因复核与修复方案
- **原误判根因**：`tests/e2e/rc312-community-full-verification.spec.ts` 原使用 `chenClaimTxt.includes("立即领取") || chenClaimTxt.includes("待领取")` 识别中奖者；然而未中奖页面标题「暂无待领取奖品」同样包含子串「待领取」，导致误将未中奖状态判为中奖状态，且 `artifacts/rc3-polished/17-giveaway-claim.png` 拍到了未中奖态；同时原通知测试仅断言 `notifTxt.length > 0`，缺乏精确业务校验。
- **结构化状态属性增强（`src/ui/giveaway-ops/AwardClaimClient.tsx`）**：
  - 未中奖视图增加 `data-testid="award-claim-none"` 与 `data-entry-state={entryState}`；
  - 中奖卡片增加 `data-testid="award-claim-card"`、`data-award-id={award.id}`、`data-award-status={award.status}`、`data-award-kind={award.kind}`，确保测试严格按结构化状态与真实接口返回值判定，彻底禁用宽泛中文子串包含匹配。
- **本轮实测捕获并同步修复的 2 项真实生产缺陷**：
  1. **近期再认证轮转会话后的 SPA CSRF 失步（403 `CSRF_INVALID`）**：
     - 现象：用户在中奖页首次点击「确认领取」收到 `403 REAUTH_REQUIRED` 后跳转 `/settings/security?returnTo=/me/giveaways/5/claim`，完成再认证时服务端轮转 `session.id` 并下发新 `csrf` Cookie，但客户端 SPA 跳回领奖页后 `api-client.ts` 的模块级 `cachedCsrf` 仍缓存旧令牌，导致再次点击「确认领取」返回 `403 CSRF_INVALID`。
     - 修复：`src/ui/forum/api-client.ts` 新增 `syncCsrfCache(token)` 并为 `apiRequest` 增加携带旧缓存令牌遇 `403 CSRF_INVALID` 时自动清缓存刷新令牌无缝重试 1 次；`src/app/settings/security/SecurityClient.tsx` 新增安全的站内 `?returnTo=` 回跳支持并在 `handleReauth` 成功后调用 `clearCsrfCache()`、在拉取会话刷新 `X-CSRF-Token` 时调用 `syncCsrfCache()`。
  2. **版主工作台领取案件后成功提示横幅瞬间清空竞态**：
     - 现象：`src/ui/moderation/ModWorkbenchClient.tsx` 中 `handleCaseAction("claim")` 写入成功提示后立即调用 `openCase()` 将 `notice` 重置为 `null`，导致用户与 WebKit 端均无法稳定看到「已领取该案件」反馈。
     - 修复：`openCase(caseId, { preserveNotice: true })` 保留操作提示横幅，并为队列项与详情面板增加 `data-testid` / `data-case-id` / `data-case-status` / `data-selected-case-id` / `data-selected-case-status` 精确锚点；同步在 `src/ui/giveaways/GiveawayEntryCard.tsx` 增加 `data-testid="giveaway-entry-card"` / `data-giveaway-id` / `data-testid="giveaway-reply-textarea"`，并在 `src/ui/admin/views/AuditView.tsx` 与 `src/ui/admin/views/JobsView.tsx` 补齐 `award.claimed`、`fulfilment.*` 等 68 项作业与审计动作中文主副标题。

---

## 二、全新隔离活动自动到期开奖与 11 项领奖闭环实证

在独立隔离栈（PostgreSQL / Redis / Meilisearch / Mailpit + `node server.js` standalone + 真实独立 Worker `WORKER_GIVEAWAY_INTERVAL_MS=500`）中运行 `tests/e2e/rc312-community-full-verification.spec.ts`（Chromium：**1/1 passed，`exit 0`，11.6m**）：

### 2.1 隔离活动与独立 Worker 自动开奖数据库实证
- **隔离活动**：`giveaway_id = "5"`，标题《秋季徒步路书电子兑换码自动开奖验收》，奖品 `1` 份电子兑换码（`code`，库存 1 份，密文入库）
- **时间线**：`closes_at = 2026-12-29T15:51:23.725Z` → `draw_at = 2026-12-29T15:51:25.725Z` → 独立 Worker 到期自动执行快照冻结与开奖，推进至 `state = "fulfilling"`（无任何假时钟脚本或直改终态）
- **两张有效参与票（来自陈知行 `user_id=4` 与苏明澈 `user_id=5`）**：
  - **唯一中奖者**：`username = "chenzhixing"`（陈知行），`entry_id = "4"`，`ticket = "T-UQDP2ZEL4Y"`，`entry_state = "won"`，`award_id = "2"`，`round = 1`，`award.status = "claimed"`，`claimed_at = "2026-12-29T15:51:32.726Z"`
  - **唯一未中奖者**：`username = "sumingche"`（苏明澈），`entry_id = "5"`，`ticket = "T-R45ZUYPEA3"`，`entry_state = "not_selected"`，`award_id = null`，`award.status = null`

### 2.2 11 项核验逐项结果
| 序号 | 核验项 | 实测结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 两名有效参与者正常报名入池 | PASS | 陈知行 (`T-UQDP2ZEL4Y`)、苏明澈 (`T-R45ZUYPEA3`) 各 1 票 |
| 2 | 正常到期由独立 Worker 自动开奖 | PASS | 活动 `#5` 自动由 `open` 推进至 `fulfilling`，零手动触发 |
| 3 | 精确识别唯一中奖用户 | PASS | 通过 `/api/me/giveaways/5` `award.status === "offered"` 与 `entry.state === "won"` 精确识别陈知行 |
| 4 | 未中奖用户页面展示正确中文状态 | PASS | 苏明澈访问 `/me/giveaways/5/claim` 显示 `[data-testid="award-claim-none"][data-entry-state="not_selected"]`、「暂无待领取奖品」与「当前状态：未中奖」，无裸英文 `not_selected` 与领奖按钮 |
| 5 | 中奖用户收到对应站内通知（非空长校验） | PASS | 校验 `/api/notifications` 存在 `event_key` 关联活动 `#5` 的中奖通知且页面精确包含「恭喜中奖！请按时领取奖品」、活动名、奖品名与 `/me/giveaways/5/claim` 直达链接 |
| 6 | 中奖用户进入真实领奖页面 | PASS | 展示 `[data-testid="award-claim-card"][data-award-id="2"][data-award-status="offered"][data-award-kind="code"]` 与可操作「确认领取」「放弃奖品」按钮 |
| 7 | 界面完成再认证回跳并点击「确认领取」 | PASS | 首次点击返回 `REAUTH_REQUIRED` → 跳 `/settings/security?returnTo=/me/giveaways/5/claim` 输入密码完成再认证自动回跳 → 再次点击「确认领取」返回 HTTP `200` |
| 8 | 验证领取后真实业务结果与兑换码核验 | PASS | 状态转为 `data-award-status="claimed"`（「已领取待履约」），展开「查看兑换码」核对明文码匹配预置库存 `RC315-TRAIL-BOOK-2026`，审计与日志零明文泄漏 |
| 9 | 页面刷新后状态持久保持 | PASS | `page.reload()` 后仍为 `data-award-status="claimed"` 与「已领取待履约」，无重新出现「确认领取」按钮 |
| 10 | 全新幂等键重复领取保持幂等 | PASS | 携带新 `Idempotency-Key` 重复调用 `POST /api/awards/2/claim` 幂等返回 `claimed`（HTTP `200`），不重复发放或生成第二条记录 |
| 11 | 非中奖用户越权领取被拒绝 | PASS | 苏明澈在近期再认证后直接 `POST /api/awards/2/claim` 返回 HTTP `404`（`NOT_FOUND`） |

---

## 三、三类奖品（兑换码 / 徽章 / 实物）测试覆盖核对

| 奖品类型 | 核心覆盖场景 | 测试文件与结果 |
| --- | --- | --- |
| **兑换码 (`code`)** | 密文入库去重、后台详情零明文、自动开奖→界面再认证→确认领取、受保护查看兑换码、刷新保持、重复领取幂等、非中奖者 `404`、到期竞争 `AWARD_EXPIRED` 与两轮候补递补、审计零明文 | `tests/e2e/rc312-community-full-verification.spec.ts` (1/1 PASS)、`tests/e2e/rc2-user-journeys.spec.ts` (`12b`, 17/17 PASS)、`tests/integration/m5-giveaway-ops.test.ts` (X016/X022/X023/X024/X026, PASS)、`tests/integration/rc38-giveaway-expiry.test.ts` (2/2 PASS) |
| **徽章 (`badge`)** | 领取直达 `delivered`、幂等写入唯一 `badge_sources` 记录、重复 `claimAward` 幂等返回且 `badge_sources` 恒为 1 行、非中奖者 `claimAward` 返回 `NOT_FOUND`、百人并发抢末位与流标返还库存 | `tests/integration/m5-giveaway-ops.test.ts` (X017–X021, X025 & 徽章授奖, PASS) |
| **实物 (`physical`)** | 收件地址 AES-256-GCM 密文落库、重复 `claimAward` 幂等返回 `claimed`、非中奖者 `claimAward` 返回 `NOT_FOUND`、非 owner 管理员越权查看收件地址返回 `FORBIDDEN`、owner 近期二步按需查看并留审计、登记物流单号推进 `delivered` 并向本人展示单号、29 日不清理/满 30 日自动清除收件资料至 `purged`、终态拒绝放弃 (`VERSION_CONFLICT`) | `tests/integration/m5-giveaway-ops.test.ts` (X025 & 徽章授奖, PASS) |

---

## 四、Chromium / Firefox / WebKit 三引擎独立登录态回归

改造 `tests/e2e/rc38-cross-engine-auth.spec.ts` 与 `rc312` 夹具导出：为三大浏览器引擎分别准备独立非沙盒成员账号（`chromium` / `firefox` / `webkit`）、独立开放口令抽奖活动与独立可领取举报案件，彻底移除 `.first()` 列表首项依赖，精确按 `[data-case-id="${targetCaseId}"]` 操作，零条件跳过。

| 浏览器引擎 | 执行命令 | 结果与退出码 | 耗时 | 独立案件终态 DB 实证 |
| --- | --- | --- | --- | --- |
| **Chromium** | `pnpm exec playwright test tests/e2e/rc38-cross-engine-auth.spec.ts --project=chromium --reporter=list` | **1/1 passed（`exit 0`）** | `40.7s` | `case_id="5"` (`report_topic`, `resource_id="8"`) → `status="dismissed"`, `assignee="xuqinghe"`, `2026-12-29T15:55:04.407Z` |
| **Firefox** | `pnpm exec playwright test tests/e2e/rc38-cross-engine-auth.spec.ts --project=firefox --reporter=list` | **1/1 passed（`exit 0`）** | `50.5s` | `case_id="6"` (`report_topic`, `resource_id="10"`) → `status="dismissed"`, `assignee="xuqinghe"`, `2026-12-29T15:55:56.038Z` |
| **WebKit** | `pnpm exec playwright test tests/e2e/rc38-cross-engine-auth.spec.ts --project=webkit --reporter=list` | **1/1 passed（`exit 0`）** | `51.3s` | `case_id="7"` (`report_topic`, `resource_id="11"`) → `status="dismissed"`, `assignee="xuqinghe"`, `2026-12-29T15:56:51.637Z` |

每个引擎均独立实测通过：成员登录 + MFA 校验、按钮模式抽奖报名与退出、普通评论不入池、指定口令评论入池并校验人数与私有票号、版主登录 + MFA、精准领取专属案件 15 分钟并确认横幅反馈、执行驳回审核并核验案件状态落库 `dismissed`。

---

## 五、持续回归测试纳入与本地全量门禁

- **新增 CI 持续回归**：在 GitHub Actions `e2e` Job 必跑套件 `tests/e2e/rc2-user-journeys.spec.ts` 中新增 `12b. 自动到期开奖、精确中奖身份判定、通知校验与真实界面领奖闭环`，并在全新未认领隔离库 `openforum_rc315_journeys`（`13007` + 独立 Worker `WORKER_GIVEAWAY_INTERVAL_MS=500`）完整实跑：**17/17 passed（`exit 0`，11.9m）**。
- **本地全量验证结果（均 `exit 0`）**：
  - `pnpm verify:contracts`：180 paths / 210 operations / 16 settings sections / 0 conflicts / 0 `z.any()`
  - `pnpm typecheck`：`exit 0`
  - `pnpm lint`：`exit 0`（0 error / 0 warning）
  - `pnpm test`：23 test files / **187/187 passed**
  - `pnpm vitest run --no-file-parallelism tests/integration/m5-giveaway-ops.test.ts tests/integration/rc38-giveaway-expiry.test.ts`：2 test files / **8/8 passed**
  - `pnpm worker:build` / `pnpm updater:build` / `pnpm build`：全部 `exit 0`

---

## 六、刷新与新增验收截图清单（已人工视觉复核与脱敏核验）

`artifacts/rc3-polished/` 现含 **82 张 PNG + `README.md`**（历史截图目录 `artifacts/rc2/`、`rc3/`、`2026-12-28/`、`rc3-final/` 均零覆盖、零删改）。本轮重点刷新/新增并经人工视觉复核的 8 张关键截图如下：

| 文件 | 页面 / 状态 | 视觉与脱敏复核结论 |
| --- | --- | --- |
| `artifacts/rc3-polished/17-giveaway-claim.png` | 真实中奖待领取态（陈知行，活动 `#5`） | PASS：显示「待领取」「确认领取」「放弃奖品」与完整中奖信息，不再误拍未中奖态 |
| `artifacts/rc3-polished/17a-giveaway-claim-offered.png` | 领奖三态留证（一）：中奖待领取 (`offered`) | PASS：结构化状态明确，按钮操作区清晰 |
| `artifacts/rc3-polished/17b-giveaway-claimed.png` | 领奖三态留证（二）：已领取待履约脱敏态 (`claimed`) | PASS：显示「已领取待履约」「领取成功」及受保护「查看兑换码」按钮，页面零明文兑换码泄露 |
| `artifacts/rc3-polished/17c-giveaway-not-selected.png` | 领奖三态留证（三）：未中奖态（苏明澈） | PASS：显示「暂无待领取奖品」与「当前状态：未中奖」，无 `not_selected` 英文或误导按钮 |
| `artifacts/rc3-polished/09-notifications.png` | 中奖者站内消息通知（陈知行） | PASS：清晰呈现「恭喜中奖！请按时领取奖品」、活动名、奖品名与领奖直达链接 |
| `artifacts/rc3-polished/29-admin-settings.png` | 管理后台可视化站点设置（滚顶重拍） | PASS：`scrollY=0` 完整展示页眉、13 分区标签、琥珀色「草稿差异预览（共变更 1 项）· 站点简介：」与绿色保存提示，无裸 JSON 或英文键前缀 |
| `artifacts/rc3-polished/33e-admin-audit.png` | 管理后台审计日志 | PASS：中文化主标题覆盖 `fulfilment.*` 等全量动作，含「奖品履约」「抽奖」等清晰中文分类 |
| `artifacts/rc3-polished/33g-admin-jobs.png` | 管理后台任务队列 | PASS：中文化主标题覆盖 68 项作业（含「奖品领取结算」「抽奖开奖结果通知」） |

---

## 七、Impeccable 项目级配置检查与处理

- **新增/更新项目级配置**：
  - 新建 `.impeccable/config.json`（`buildPath: "code"`、`stalenessCheck: false`、`hook: { enabled: true, quiet: true }`、`detector: { ignoreFiles: ["artifacts/**", "mail/**"] }`）。
  - 在 `.gitignore` 追加 5 条 Impeccable 运行时缓存忽略规则（`.impeccable/.cache/`、`*.tmp`、检测报告缓存等），未引入任何第三方 npm 依赖，未改动全局用户环境或钩子配置。
- **验证结果**：
  - `impeccable doctor --json` 对 `.impeccable/config.json` 报告 **0 schema 告警**；其列出的 3 条提示均指向原始中文产品/设计规范文档 `PRODUCT.md` 与 `DESIGN.md`（级别均为提示路由而非自动修复），严格遵守 `AGENTS.md` 项目保护边界，**保持原始 `PRODUCT.md` 与 `DESIGN.md` 零修改**。
  - `impeccable detect src public --json` 返回 `[]`（0 项设计反模式告警）。

---

## 八、环境隔离、合规核验与交付准备度

- **隔离环境清理**：本轮临时创建的 `openforum-rc315-{postgres,redis,meilisearch,mailpit}` 4 容器、`openforum-rc315-net` 网络及全部临时 Node 进程已彻底销毁；`docker ps -a` 核验仅保留原开发 4 容器（`openforum-{postgres,redis,meilisearch,mailpit}`）且全部 `healthy`。
- **敏感信息与主体模板保护**：仓库 `legal/operator.json` 保持 22/22 项全 `null` 未改动；新增代码、文档与截图零真实凭据、零明文兑换码、零个人隐私数据、零本机绝对路径。
- **未验证外部项边界（保持 `PENDING`）**：`M8-03` / `Q053` 与 `qa/provider-matrix.csv` 中需要真实外部凭据与运营主体签署的 8 项（Google OAuth、GitHub OAuth、Google One Tap、Turnstile、正式 SMTP、S3/R2、授权外部镜像仓库、运营主体签署）继续明确保持 `PENDING_REAL_CREDENTIALS`，未伪造联调结果。
- **结论**：RC.3.15 四项定向验收整改全部闭环且实测通过，待最终 `HEAD` 推送至 `origin fix/rc22-ci-brand` 且远端 GitHub Actions 4/4 Job 全绿后，即可具备合并 `main` 与进入 RC.4 Staging 部署的完整条件（本次严格停留在修复分支等待最终合并确认）。
