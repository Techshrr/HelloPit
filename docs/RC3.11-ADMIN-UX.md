# RC.3.11 管理后台全面产品化审计与整改报告

> 范围说明：OpenForum 管理后台共包含 **27 个一级导航入口 + 2 个详情子路由**（合计 29 个 `src/app/admin/**/page.tsx` 页面），按 `src/ui/admin/nav.ts` 单一事实源分为 5 个导航分组：工作台、用户与内容、社区运营、站点与邮件、系统与安全。
>
> 本文档由 Wave B Worker 5（`@rc311-admin-ops-views`）编制，精确记录全部运营与治理视图的实改结果与验证状态，并同步索引 Wave B Worker 4（`@rc311-admin-config`）负责的配置、成长、外观与系统集成模块路径；**未由本 Worker 直接验证的并行模块均诚实标注状态，待主控归并后统一复核**。

## 一、核心整改原则

1. **统一中文枚举与语义色调**：全部复用 `src/ui/admin/format.ts` 新增的 `userStatusLabel/Tone`、`settingsStateLabel/Tone`、`giveawayStateLabel/Tone`、`giveawayEntryModeLabel`、`awardStatusLabel/Tone`、`caseStatusLabel/Tone`、`appealStatusLabel/Tone`、`jobStatusLabel/Tone`、`privacyStatusLabel/Tone`、`privacyKindLabel`、`inviteStatusLabel/Tone`；对于数据库 `CHECK` 约束存在但 `format.ts` 暂未覆盖的键（`erased`、`declined`、`unclaimed`、`resolved`、`dismissed`、`submitted`、`leased`、`retry`、`queued`），已在对应视图做精确补齐映射。
2. **彻底去 JSON 化（抽奖详情与履约）**：`GiveawayDetailView.tsx` 移除全部 `JSON.stringify(...)` 原始输出，改为结构化中文统计徽章、开奖执行记录摘要卡片与按字段排列的收件地址键值卡片（含「隐藏收件信息」即时脱敏清理按钮）。
3. **契约对齐与共享 CSRF 缓存**：`AdminLegalClient.tsx`、`AdminLinksClient.tsx`、`AdminPrivacyClient.tsx` 全面由裸 `fetch("/api/auth/context")` 迁移至 `apiRequest`（单飞 CSRF 缓存，消除并发覆写 Cookie 竞态）并补齐 `Idempotency-Key` 与 `If-Match` 契约头（对照 `src/contracts/registry.ts`）。
4. **暗色模式、表格列宽与移动端横向滚动保护**：移除管理客户端中的未定义 CSS 变量（`--radius-card`、`--surface-2`）与硬编码 `text-white`；为全部数据表关键列补齐 `whitespace-nowrap`、`min-w-0`（防止宽表撑破分栏布局）和 `title` 截断悬浮提示；复用 `Table` 原语横向滚动容器保护移动端阅读。
5. **死路由/文案修正**：将 `ModerationView.tsx` 中指向不存在页面的 `/rulings` 文案修正为真实公开路由 `/ruling`。

## 二、全量后台模块清单（27 导航项 + 2 详情页）

| # | 路由 | 导航分组 | 最低权限 | 对应视图 / 客户端组件 | 主要整改内容 | 责任方与状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `/admin` | 工作台 | 版主 | `src/ui/admin/views/OverviewView.tsx` | 审计确认指标卡分组（待处理/社区动态/系统运行）、跳转筛选链接、空态/加载态/降级提示均无裸英文与死链；`todo` 仅为内部类型键 | Worker 5 · 已审计通过 |
| 2 | `/admin/moderation` | 工作台 | 版主 | `src/ui/admin/views/ModerationView.tsx` | 复用 `caseStatusLabel/Tone`（补齐 `resolved`/`dismissed`/`pending_review`）；`targetType` 与举报原因标签中文化；列表区加 `min-w-0` 防分栏撑破；主题链接补 `title`；修正 `/rulings` → `/ruling` | Worker 5 · 已整改验证 |
| 3 | `/admin/reports` | 工作台 | 版主 | `src/ui/admin/views/ModerationView.tsx`（`defaultStatus="reported"`） | 同内容审核视图，默认筛选 `reported` 队列，状态/对象/原因全中文 | Worker 5 · 已整改验证 |
| 4 | `/admin/appeals` | 工作台 | 管理员 | `src/ui/admin/views/AppealsView.tsx` | 复用 `appealStatusLabel/Tone`（补齐 `submitted`/`resolved`）；结果兼容 `overturn/overturned`、`uphold/upheld`；表格列宽与截断 `title` 优化 | Worker 5 · 已整改验证 |
| 5 | `/admin/users` | 用户与内容 | 管理员 | `src/ui/admin/views/UsersView.tsx` | **RC.3.9 #5**：复用 `userStatusLabel/Tone`（补齐 `erased`→已注销），`active/pending/restricted/banned/closing/erased/deleted` 全中文化与语义色调；优化列宽防折行 | Worker 5 · 已整改验证 |
| 6 | `/admin/users/[id]` | 用户与内容（子详情） | 管理员 | `src/ui/admin/views/UserDetailView.tsx` | **RC.3.9 #5**：账号状态徽章改为 `userStatusLabel/Tone`（含 `erased`）；徽章 ID 提示语去开发术语；保留全部高危二次认证与审计确认弹窗 | Worker 5 · 已整改验证 |
| 7 | `/admin/categories` | 用户与内容 | 管理员 | `src/ui/admin/views/CategoriesView.tsx` | 图标名由裸英文（如 `MessagesSquare`）改为 `TRUSTED_ICON_OPTIONS` 中文标签（悬浮显示键名）；问答状态徽章化；去重迁移预检文案；优化列宽 | Worker 5 · 已整改验证 |
| 8 | `/admin/tags` | 用户与内容 | 管理员 | `src/ui/admin/views/TagsView.tsx` | 归档态改为 `warn` 语义色；优化 Slug 字段说明；消除标签合并预检文案重复数量括号；列宽 `whitespace-nowrap` | Worker 5 · 已整改验证 |
| 9 | `/admin/badges` | 用户与内容 | 管理员 | `src/ui/admin/views/BadgesView.tsx` | 图标名改为 `TRUSTED_ICON_OPTIONS` 中文标签；优化 Slug 字段说明与种子窗口联动链接；列宽保护 | Worker 5 · 已整改验证 |
| 10 | `/admin/announcements` | 用户与内容 | 管理员 | `src/ui/admin/views/AnnouncementsView.tsx` | 审计确认发布/草稿/撤下状态均中文；补齐标题最小宽度与范围/状态/操作列 `whitespace-nowrap` | Worker 5 · 已整改验证 |
| 11 | `/admin/invites` | 用户与内容 | 管理员 | `src/ui/admin/views/InvitesView.tsx` | 邀请码、候补审批（`pending`/`verified`/`approved`/`declined`）与两层邀请树用户状态全部中文化；新生成批次增加「复制全部」按钮；列表补齐顶部分页 | Worker 5 · 已整改验证 |
| 12 | `/admin/growth` | 社区运营 | 管理员 | `src/ui/admin/views/GrowthView.tsx` | 成长/等级/签到/补签规则可视化编辑器（对照 `src/ui/admin/growth/**`） | Worker 4 · 并行整改中，待主控归并复核 |
| 13 | `/admin/tasks` | 社区运营 | 管理员 | `src/ui/admin/views/TasksView.tsx` | 任务定义与周期中文化（配合 `format.ts` 的 `taskEventLabel`/`taskPeriodLabel`） | Worker 4 · 并行整改中，待主控归并复核 |
| 14 | `/admin/rankings` | 社区运营 | 管理员 | `src/ui/admin/views/RankingsView.tsx` | 榜单设置与 `1970-01-01`「全部时间」文案统一 | Worker 4 · 并行整改中，待主控归并复核 |
| 15 | `/admin/giveaways` | 社区运营 | 管理员 | `src/ui/admin/views/GiveawaysView.tsx` | 复用 `giveawayStateLabel/Tone` 与 `giveawayEntryModeLabel`；新增 `drawState` 中文徽章；列宽 `whitespace-nowrap` 优化 | Worker 5 · 已整改验证 |
| 16 | `/admin/giveaways/[id]` | 社区运营（子详情） | 管理员 | `src/ui/admin/views/GiveawayDetailView.tsx` | **核心去 JSON 化**：`entryCounts` 与 `awardCounts` 转为结构化中文计数徽章；`revealedAddress` 转为含「隐藏收件信息」按钮的键值卡片；补充 `detail.draw` 开奖记录卡片；快照 `frozen`/审核弹窗标题/复核结论/发放 ID 全部去英文与去开发术语 | Worker 5 · 已整改验证 |
| 17 | `/admin/settings` | 站点与邮件 | 管理员 | `src/ui/admin/views/SettingsView.tsx` + `src/ui/admin/settings/{SectionForm,CoreSectionForms,PolicySectionForms,FormControls,section-meta}.tsx` | 13 分区可视化表单配置中心，原始 JSON 退入默认折叠高级排障模式 | Worker 4 · 并行整改中，待主控归并复核 |
| 18 | `/admin/appearance` | 站点与邮件 | 管理员 | `src/ui/admin/views/AppearanceView.tsx` | 外观品牌配置文案与状态检查 | Worker 4 · 并行整改中，待主控归并复核 |
| 19 | `/admin/mail` | 站点与邮件 | 管理员 | `src/ui/admin/views/MailView.tsx` | 邮件模板预览、日志与重试反馈优化 | Worker 4 · 并行整改中，待主控归并复核 |
| 20 | `/admin/links` | 站点与邮件 | 管理员 | `src/ui/outbound/AdminLinksClient.tsx` | 迁移 `apiRequest`（单飞 CSRF + `Idempotency-Key` + `If-Match`）；修复未定义 CSS 变量与暗色按钮对比度；`action`/`status`/`verdict`/`reports.status`/`reportReasons`/`stats.decision` 全中文化；补齐空态/错误态/刷新与 Tab ARIA 语义 | Worker 5 · 已整改验证 |
| 21 | `/admin/legal` | 站点与邮件 | 管理员 | `src/ui/legal/AdminLegalClient.tsx` | 迁移 `apiRequest`（单飞 CSRF + `Idempotency-Key`）；`slug`/`locale`/`status`（复用 `settingsStateLabel/Tone`）全中文化；补齐 `Field`/`Select`/`Textarea`/`EmptyState`/`ErrorState`/刷新按钮与暗色语义令牌 | Worker 5 · 已整改验证 |
| 22 | `/admin/moderators` | 系统与安全 | 所有者 | `src/ui/admin/views/ModeratorsView.tsx` | 审计确认权限矩阵与任期状态均中文化；优化 ID 输入占位符文案与表格列宽 `whitespace-nowrap` | Worker 5 · 已整改验证 |
| 23 | `/admin/audit` | 系统与安全 | 管理员 | `src/ui/admin/views/AuditView.tsx` | 结果徽章中文化（`ok`→成功、`denied`→已拒绝、`error`→失败）；`system`→「系统」；动作按域前缀展示中文标签并保留等宽动作码便于溯源；原因列补 `title` | Worker 5 · 已整改验证 |
| 24 | `/admin/privacy` | 系统与安全 | 管理员 | `src/ui/privacy/AdminPrivacyClient.tsx` | 迁移 `apiRequest`（单飞 CSRF + `Idempotency-Key`）；复用 `privacyKindLabel`/`privacyStatusLabel/Tone`（补齐 `queued`→排队中）；日期改为 `formatShortDate`；补齐空态/错误态/刷新与 Toast 反馈 | Worker 5 · 已整改验证 |
| 25 | `/admin/auth` | 系统与安全 | 所有者 | `src/ui/admin/views/IntegrationsView.tsx` | 登录与第三方 OAuth/MFA 集成配置 | Worker 4 · 并行整改中，待主控归并复核 |
| 26 | `/admin/smtp` | 系统与安全 | 所有者 | `src/ui/admin/views/IntegrationsView.tsx` | SMTP 发信服务加密配置与测试发送 | Worker 4 · 并行整改中，待主控归并复核 |
| 27 | `/admin/storage` | 系统与安全 | 所有者 | `src/ui/admin/views/IntegrationsView.tsx` | 对象存储与 Meilisearch 检索配置 | Worker 4 · 并行整改中，待主控归并复核 |
| 28 | `/admin/jobs` | 系统与安全 | 管理员（只读）/ 所有者（重放） | `src/ui/admin/views/JobsView.tsx` | 复用 `jobStatusLabel/Tone`（补齐 `leased`→执行中、`retry`→待重试）；筛选下拉去掉英文后缀；常见作业类型显示中文并保留原始事件键；错误摘要补 `title` 与列宽保护 | Worker 5 · 已整改验证 |
| 29 | `/admin/upgrade` | 系统与安全 | 所有者 | `src/ui/admin/views/UpgradeView.tsx` | 系统升级能力检测与发布流（配合 `format.ts` 的 `upgradeStateLabel`） | Worker 4 · 并行整改中，待主控归并复核 |

> 说明：公共共享壳 `AdminLayoutShell.tsx`、`AdminPageHeader.tsx`、`BatchResultBanner.tsx`、`ReasonConfirmDialog.tsx`、`nav.ts` 与 `format.ts` 由 Worker 4 独占维护。

## 三、Worker 5 静态检查与自测记录

- `pnpm exec eslint`（覆盖全部 15 个运营/治理视图 + `AdminLegalClient.tsx` / `AdminLinksClient.tsx` / `AdminPrivacyClient.tsx`，共 18 个文件）：**exit 0（0 errors, 0 warnings）**。
- `pnpm typecheck`（全仓 `tsc --noEmit`）：**exit 0（0 errors）**。
- 静态残留扫描（18 个独占文件）：
  - `JSON.stringify`：**0 处**
  - 裸 `fetch("/api/auth/context")`：**0 处**
  - 死路径 `/rulings`：**0 处**
  - `TODO` / `FIXME` / `console.log`：**0 处**

## 四、后续待 Wave C 独立复核项

- 真实浏览器桌面（1280/1440px）与移动（390/320px）下逐页截屏核验（重点：`/admin/users`、`/admin/giveaways/[id]`、`/admin/settings`、`/admin/growth`、`/admin/links`、`/admin/legal`、`/admin/privacy`、`/admin/jobs`、`/admin/audit`）。
- 核实并行 Worker 4 完成后，`format.ts` 中若补充 `erased`/`declined`/`unclaimed`/`resolved`/`dismissed`/`submitted`/`leased`/`retry`/`queued`，视图层可按需精简本地薄包装函数。
