# RC.3.12 / RC.3.14 / RC.3.15 精修评审截图索引（`artifacts/rc3-polished/`）

- 生成时间：2026-12-29T15:54:19.313Z（`29-admin-settings.png` 于 2026-12-30T00:14:33+08:00 滚顶重拍更新）
- 站点品牌：山野同行（自然简体中文虚构社区数据）
- 截图总数：**82** 张（含 41 封邮件可视化预览索引页及 RC.3.15 领奖三态 `17a`/`17b`/`17c`）
- 运行环境：完全隔离 Docker 网络 `openforum-rc315-net` + 独立库 `openforum_rc315_verify` + `node server.js` standalone + 真实独立 Worker
- 安全脱敏：重置密码截图 `22-auth-reset-password.png` 已默认隐藏令牌且 DOM 不含明文 token；已领取截图 `17b-giveaway-claimed.png` 未展开明文兑换码；已同步替换修复 `artifacts/rc3-final/22-auth-reset-password.png`。

## 全量截图清单

| 文件名 | 分区 | 页面标题 | 路由 | 视口 | 主题 | 身份 | 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `30-admin-appearance.png` | 管理 | 外观品牌管理 | `/admin/appearance` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33b-admin-giveaway-detail.png` | 管理 | 抽奖活动详情（去 JSON 化中文统计） | `/admin/giveaways/1` | 1440×900 | 浅色 | 管理员（周临渊） | PASS |
| `24-admin-moderation.png` | 管理 | 内容审核队列（含待审评论） | `/admin/moderation` | 1440×900 | 浅色 | 管理员（周临渊） | PASS |
| `16-comment-giveaway-entry.png` | 前台 | 主题页评论参与抽奖（口令已入池） | `/t/2` | 1440×900 | 浅色 | 成员（唐未眠） | PASS |
| `14-giveaways-list.png` | 前台 | 抽奖活动列表（4 种模式齐备） | `/giveaways` | 1440×900 | 浅色 | 成员（唐未眠） | PASS |
| `15-giveaway-detail.png` | 前台 | 抽奖活动详情（按钮报名） | `/giveaways/2` | 1440×900 | 浅色 | 成员（唐未眠） | PASS |
| `39-mobile-390-giveaway.png` | 移动端 | 抽奖详情（390px） | `/giveaways/2` | 390×844 | 浅色 | 成员（唐未眠） | PASS |
| `17c-giveaway-not-selected.png` | 前台 | 领奖页未中奖态（全中文状态） | `/me/giveaways/5/claim` | 1440×900 | 浅色 | 未中奖成员（苏明澈） | PASS |
| `09-notifications.png` | 前台 | 消息通知（含自动开奖精确中奖通知与领奖链接） | `/notifications` | 1440×900 | 浅色 | 中奖成员（陈知行） | PASS |
| `17-giveaway-claim.png` | 前台 | 中奖与领奖页（真实中奖待领取态） | `/me/giveaways/5/claim` | 1440×900 | 浅色 | 中奖成员（陈知行） | PASS |
| `17a-giveaway-claim-offered.png` | 前台 | 中奖与领奖页（待领取态 offered） | `/me/giveaways/5/claim` | 1440×900 | 浅色 | 中奖成员（陈知行） | PASS |
| `17b-giveaway-claimed.png` | 前台 | 中奖与领奖页（已领取待履约脱敏态） | `/me/giveaways/5/claim` | 1440×900 | 浅色 | 中奖成员（陈知行） | PASS |
| `35b-mobile-320-home.png` | 移动端 | 首页（320px） | `/` | 320×720 | 浅色 | 访客 | PASS |
| `35d-mobile-375-home.png` | 移动端 | 首页（375px） | `/` | 375×812 | 浅色 | 访客 | PASS |
| `35a-mobile-390-home.png` | 移动端 | 首页（390px） | `/` | 390×844 | 浅色 | 访客 | PASS |
| `35c-mobile-430-home.png` | 移动端 | 首页（430px） | `/` | 430×932 | 浅色 | 访客 | PASS |
| `01c-home-768-light.png` | 前台 | 首页（768px） | `/` | 768×1024 | 浅色 | 访客 | PASS |
| `01f-home-1024-light.png` | 前台 | 首页（1024px） | `/` | 1024×768 | 浅色 | 访客 | PASS |
| `01e-home-1280-light.png` | 前台 | 首页（1280px） | `/` | 1280×800 | 浅色 | 访客 | PASS |
| `01-home-1440-light.png` | 前台 | 首页（1440px） | `/` | 1440×900 | 浅色 | 访客 | PASS |
| `01b-home-1920-light.png` | 前台 | 首页（1920px） | `/` | 1920×1080 | 浅色 | 访客 | PASS |
| `01d-home-page2.png` | 前台 | 首页第 2 页（分页验证） | `/?page=2` | 1440×900 | 浅色 | 访客 | PASS |
| `03-category-general.png` | 前台 | 分类节点页（综合讨论） | `/c/general` | 1440×900 | 浅色 | 访客 | PASS |
| `06-search-results.png` | 前台 | 搜索结果页 | `/search?q=PostgreSQL` | 1440×900 | 浅色 | 访客 | PASS |
| `13-rankings.png` | 前台 | 社区排行榜（全部时间无 1970-01-01） | `/rankings` | 1440×900 | 浅色 | 访客 | PASS |
| `18a-outbound-warn.png` | 前台 | 外链跳转提醒确认页 | `/jump/Sa53ISUMDoqqsjVlKPZhpttaAAJvrb-5` | 1440×900 | 浅色 | 访客 | PASS |
| `18b-outbound-blocked.png` | 前台 | 风险外链拦截提示页 | `/jump/f-RM4BT1L8DBqW1Zx0xRBnHZh295vOT_` | 1440×900 | 浅色 | 访客 | PASS |
| `18c-legal-terms.png` | 前台 | 服务条款（本地占位主体） | `/legal/terms` | 1440×900 | 浅色 | 访客 | PASS |
| `18d-not-found-404.png` | 前台 | 404 页面 | `/this-page-does-not-exist-rc312` | 1440×900 | 浅色 | 访客 | PASS |
| `19-auth-login.png` | 认证 | 登录页 | `/login` | 1440×900 | 浅色 | 访客 | PASS |
| `20-auth-register.png` | 认证 | 注册页 | `/register` | 1440×900 | 浅色 | 访客 | PASS |
| `21-auth-forgot-password.png` | 认证 | 找回密码页 | `/forgot-password` | 1440×900 | 浅色 | 访客 | PASS |
| `22-auth-reset-password.png` | 认证 | 重置密码页（令牌已默认隐藏脱敏） | `/reset-password#token=***` | 1440×900 | 浅色 | 访客 | PASS |
| `22b-auth-waitlist.png` | 认证 | 候补名单页 | `/waitlist` | 1440×900 | 浅色 | 访客 | PASS |
| `36a-mobile-390-topic.png` | 移动端 | 帖子详情（390px 代码块工具栏零遮挡） | `/t/2` | 390×844 | 浅色 | 访客 | PASS |
| `36b-mobile-320-topic.png` | 移动端 | 帖子详情（320px 代码块工具栏零遮挡） | `/t/2` | 320×720 | 浅色 | 访客 | PASS |
| `41-mobile-390-drawer.png` | 移动端 | 移动导航抽屉展开态（390px） | `/` | 390×844 | 浅色 | 访客 | PASS |
| `37a-mobile-390-login.png` | 移动端 | 登录页（390px） | `/login` | 390×844 | 浅色 | 访客 | PASS |
| `37b-mobile-390-register.png` | 移动端 | 注册页（390px） | `/register` | 390×844 | 浅色 | 访客 | PASS |
| `37c-mobile-320-register.png` | 移动端 | 注册页（320px） | `/register` | 320×720 | 浅色 | 访客 | PASS |
| `mail-preview-index.png` | 邮件 | 41 封邮件模板可视化预览索引页 | `artifacts/rc3-polished/mail-preview/index.html` | 1440×900 | 浅色 | 人工复核 | PASS |
| `02-home-1440-dark.png` | 前台 | 首页暗色模式 | `/` | 1440×900 | 深色 | 访客 | PASS |
| `04-topic-detail.png` | 前台 | 帖子详情（独立工具栏代码块 + 多楼层 + 双身份标签） | `/t/2` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `05-editor-new.png` | 前台 | 发帖编辑器（含 Markdown 工具栏） | `/new` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `07-user-profile.png` | 前台 | 用户个人主页 | `/u/owner_owner` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `08a-settings-profile.png` | 前台 | 用户资料设置 | `/settings/profile` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `08b-settings-security.png` | 前台 | 账号安全设置 | `/settings/security` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `08c-settings-notifications.png` | 前台 | 通知偏好设置 | `/settings/notifications` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `08d-settings-privacy.png` | 前台 | 隐私与数据设置 | `/settings/privacy` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `08e-settings-invites.png` | 前台 | 我的邀请 | `/settings/invites` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `09b-bookmarks.png` | 前台 | 我的收藏 | `/bookmarks` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `09c-drafts.png` | 前台 | 我的草稿 | `/drafts` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `09d-following.png` | 前台 | 我的关注 | `/following` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `09e-me-posts.png` | 前台 | 我的帖子 | `/me/posts` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `09f-me-giveaways.png` | 前台 | 我的抽奖 | `/me/giveaways` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `10-growth-center.png` | 前台 | 成长中心 | `/growth` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `11-daily-checkin.png` | 前台 | 每日签到（7 列月历） | `/check-in` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `12-tasks-center.png` | 前台 | 任务中心 | `/tasks` | 1440×900 | 浅色 | 成员（陈知行） | PASS |
| `38-mobile-390-checkin.png` | 移动端 | 每日签到（390px） | `/check-in` | 390×844 | 浅色 | 成员（陈知行） | PASS |
| `40-mobile-390-profile.png` | 移动端 | 个人中心设置（390px） | `/settings/profile` | 390×844 | 浅色 | 成员（陈知行） | PASS |
| `22c-auth-mfa-challenge.png` | 认证 | 二步验证挑战页（MFA） | `/auth/challenge` | 1440×900 | 浅色 | 版主（许清禾） | PASS |
| `23-mod-workbench.png` | 管理 | 版主工作台（含操作摘要） | `/mod` | 1440×900 | 浅色 | 版主（许清禾） | PASS |
| `26-admin-users.png` | 管理 | 用户管理（状态全中文） | `/admin/users` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `29-admin-settings.png` | 管理 | 可视化站点设置（含中文差异预览，无裸 JSON） | `/admin/settings` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `32-admin-growth.png` | 管理 | 可视化成长规则（含影响评估试算） | `/admin/growth` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `25-admin-overview.png` | 管理 | 管理后台概览 | `/admin` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `27-admin-moderators.png` | 管理 | 版主管理 | `/admin/moderators` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `28-admin-categories.png` | 管理 | 分类管理 | `/admin/categories` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `28b-admin-tags.png` | 管理 | 标签管理 | `/admin/tags` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `28c-admin-badges.png` | 管理 | 徽章管理 | `/admin/badges` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `28d-admin-announcements.png` | 管理 | 公告管理 | `/admin/announcements` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `28e-admin-invites.png` | 管理 | 邀请与候补管理 | `/admin/invites` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `31-admin-mail.png` | 管理 | 邮件模板与投递日志 | `/admin/mail` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `32b-admin-tasks.png` | 管理 | 任务运营 | `/admin/tasks` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `32c-admin-rankings.png` | 管理 | 榜单配置 | `/admin/rankings` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33-admin-giveaways.png` | 管理 | 抽奖管理列表 | `/admin/giveaways` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33c-admin-links.png` | 管理 | 外链策略管理 | `/admin/links` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33d-admin-legal.png` | 管理 | 法律条款管理 | `/admin/legal` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33e-admin-audit.png` | 管理 | 审计日志 | `/admin/audit` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33f-admin-privacy.png` | 管理 | 隐私工单管理 | `/admin/privacy` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `33g-admin-jobs.png` | 管理 | 后台任务队列 | `/admin/jobs` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |
| `34-admin-upgrade.png` | 管理 | 系统升级 | `/admin/upgrade` | 1440×900 | 浅色 | 站点所有者（林栖） | PASS |

## 与旧版 `artifacts/rc3-final/` 新旧对照表

| 文件名 | `rc3-final`（旧） | `rc3-polished`（新） | 主要精修/修复变化 |
| --- | --- | --- | --- |
| `30-admin-appearance.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `33b-admin-giveaway-detail.png` | 新增 | 已生成 | 彻底去除 `JSON.stringify` 统计与收件地址，改为结构化中文徽章与地址卡片 |
| `24-admin-moderation.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `16-comment-giveaway-entry.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `14-giveaways-list.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `15-giveaway-detail.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `39-mobile-390-giveaway.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `17c-giveaway-not-selected.png` | 新增 | 已生成 | 领奖三态留证（三）：唯一未中奖者页面（`data-entry-state="not_selected"`，中文「当前状态：未中奖」，无领奖按钮） |
| `09-notifications.png` | 存在 | 已生成 | 自动到期开奖后唯一中奖者精确站内中奖通知（含活动标题、奖品名与领奖直达链接） |
| `17-giveaway-claim.png` | 存在 | 已生成 | 真实自动开奖唯一中奖者待领取态（`data-award-status="offered"`，含「确认领取」按钮） |
| `17a-giveaway-claim-offered.png` | 新增 | 已生成 | 领奖三态留证（一）：中奖待领取态（`offered`，与 `17-giveaway-claim.png` 同步） |
| `17b-giveaway-claimed.png` | 新增 | 已生成 | 领奖三态留证（二）：真实 UI 近期再认证跳回并确认领取后的已领取待履约脱敏态（未展开明文兑换码） |
| `35b-mobile-320-home.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `35d-mobile-375-home.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `35a-mobile-390-home.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `35c-mobile-430-home.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `01c-home-768-light.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `01f-home-1024-light.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `01e-home-1280-light.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `01-home-1440-light.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `01b-home-1920-light.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `01d-home-page2.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `03-category-general.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `06-search-results.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `13-rankings.png` | 存在 | 已生成 | 周期修正为「全部时间」，彻底消除 `1970-01-01` |
| `18a-outbound-warn.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `18b-outbound-blocked.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `18c-legal-terms.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `18d-not-found-404.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `19-auth-login.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `20-auth-register.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `21-auth-forgot-password.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `22-auth-reset-password.png` | 存在 | 已生成 | 默认隐藏重置令牌并清除 URL fragment，DOM 无明文 token（同步修复旧版） |
| `22b-auth-waitlist.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `36a-mobile-390-topic.png` | 存在 | 已生成 | 390px 代码块复制按钮独立置顶工具栏，零遮挡正文 |
| `36b-mobile-320-topic.png` | 存在 | 已生成 | 320px 极窄屏代码块工具栏与长标题零溢出、零遮挡 |
| `41-mobile-390-drawer.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `37a-mobile-390-login.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `37b-mobile-390-register.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `37c-mobile-320-register.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `mail-preview-index.png` | 新增 | 已生成 | 41 封事务邮件可视化预览索引页（实投 Mailpit 11030/18030） |
| `02-home-1440-dark.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `04-topic-detail.png` | 存在 | 已生成 | 代码块升级独立顶部工具栏 `.of-code-block` + Shiki 双主题高亮 + 楼层范围精确化 |
| `05-editor-new.png` | 存在 | 已生成 | 新增 Markdown 格式工具栏（加粗/行内代码/代码块/引用/链接） |
| `07-user-profile.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `08a-settings-profile.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `08b-settings-security.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `08c-settings-notifications.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `08d-settings-privacy.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `08e-settings-invites.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `09b-bookmarks.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `09c-drafts.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `09d-following.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `09e-me-posts.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `09f-me-giveaways.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `10-growth-center.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `11-daily-checkin.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `12-tasks-center.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `38-mobile-390-checkin.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `40-mobile-390-profile.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `22c-auth-mfa-challenge.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `23-mod-workbench.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `26-admin-users.png` | 存在 | 已生成 | 用户状态彻底中文化（`active`→「正常」等），列宽防折行 |
| `29-admin-settings.png` | 存在 | 已生成 | 全面可视化配置表单（13 分区）+ 中文草稿差异预览（「站点简介：」，无 `site.description:` 前缀），状态徽章中文化，JSON 默认折叠 |
| `32-admin-growth.png` | 存在 | 已生成 | Lv.1–10 行内可视化表格编辑器 + 影响评估试算，JSON 默认折叠 |
| `25-admin-overview.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `27-admin-moderators.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `28-admin-categories.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `28b-admin-tags.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `28c-admin-badges.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `28d-admin-announcements.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `28e-admin-invites.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `31-admin-mail.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
| `32b-admin-tasks.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `32c-admin-rankings.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `33-admin-giveaways.png` | 存在 | 已生成 | 抽奖状态/模式全面中文化，操作流程清晰 |
| `33c-admin-links.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `33d-admin-legal.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `33e-admin-audit.png` | 新增 | 已生成 | 审计日志表格全量覆盖中文动作副标题 |
| `33f-admin-privacy.png` | 新增 | 已生成 | RC.3.12 新增全量覆盖截图 |
| `33g-admin-jobs.png` | 新增 | 已生成 | 后台任务队列全量覆盖中文任务类型副标题 |
| `34-admin-upgrade.png` | 存在 | 已生成 | 统一 Design Tokens / 暗色对比度 / 简体中文细节精修 |
