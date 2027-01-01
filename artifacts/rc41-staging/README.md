# OpenForum v1.2 RC.4.1 · 公网测试环境真机验收截图索引（脱敏）

- **采集地址**：`https://www.hellopit.com`（运行代码基线：`1134218ce9641b1da1f1ce3817511c21bfa15ebe`，分支：`fix/rc41-hardening`）
- **采集引擎**：Playwright Chromium（`zh-CN` / `Asia/Shanghai`）
- **脱敏声明**：全部 25 张截图均不含真实密码、SSH 私钥、TOTP 种子、恢复码、会话令牌或真实个人信息；后台与账号安全页中站长邮箱已打码显示；有内容态使用的均为临时注入且验收后已精准清理的虚构中文数据。
- **已知展示说明**：首次访问且未点选 Cookie 偏好横幅时，Playwright `fullPage: true` 长图截图会把 `position: fixed; bottom: 0` 的 Cookie 横幅定格在首屏底部位置；真实用户滚动时该横幅始终贴合浏览器窗口底边。重拍的 `populated-ruling-1440.png` 与 `populated-giveaways-page2-1440.png` 已先点击「全部拒绝」以呈现无遮挡全页效果。

## 一、空状态真机截图（10 张）

| 文件名 | 路由 | 视口 | 主题 | 状态与核验要点 |
| --- | --- | --- | --- | --- |
| `empty-home-1440-light.png` | `/` | `1440×900` | 浅色 | 干净空态，无开发说明文案，右栏合并成长/签到/榜单入口且无重复发布按钮 |
| `empty-home-1440-dark.png` | `/` | `1440×900` | 深色 | 深色主题背景/边框/对比度正常，零溢出 |
| `empty-home-390-light.png` | `/` | `390×844` | 浅色 | 手机端空态，零横向溢出 |
| `empty-home-320-light.png` | `/` | `320×568` | 浅色 | 极小屏空态，零横向溢出 |
| `empty-login-1440.png` | `/login` | `1440×900` | 浅色 | 未启用 OAuth 时无第三方登录误导文案，仅展示邮箱密码表单 |
| `empty-register-1440.png` | `/register` | `1440×900` | 浅色 | 必选法律文档未发布 / 无正式 SMTP 时诚实提示暂停注册 |
| `empty-forgot-password-1440.png` | `/forgot-password` | `1440×900` | 浅色 | 找回密码页面状态诚实清晰，无虚假外部投递承诺 |
| `empty-legal-terms-1440.png` | `/legal/terms` | `1440×900` | 浅色 | 中文「暂未发布」规范态，无 `{{...}}`、无 `English` 切换、无 `SHA-256` |
| `empty-search-1440.png` | `/search?q=openforum` | `1440×900` | 浅色 | 私密态显式展示「站内搜索暂未对访客开放」，无「标签 slug」等开发术语 |
| `empty-giveaways-1440.png` | `/giveaways` | `1440×900` | 浅色 | 开关关闭态提示暂停发起新活动，保留历史与领奖权益说明 |

## 二、有内容态前台截图（12 张，临时 `rc41_verify_*` 数据已精准清理）

| 文件名 | 路由 | 视口 | 主题 | 状态与核验要点 |
| --- | --- | --- | --- | --- |
| `populated-home-1440-light.png` | `/` | `1440×900` | 浅色 | 36 篇中文主题（首页 35 + 第 2 页 1），置顶/精华/锁定徽章与 `1 / 2` 分页完整 |
| `populated-home-1440-dark.png` | `/` | `1440×900` | 深色 | 深色主题高密度列表清晰耐看，零溢出 |
| `populated-home-1920.png` | `/` | `1920×1080` | 浅色 | 宽屏三栏居中布局，零溢出 |
| `populated-home-1024.png` | `/` | `1024×768` | 浅色 | 小桌面/横屏平板适配，零溢出 |
| `populated-home-768.png` | `/` | `768×1024` | 浅色 | 竖屏平板单双栏切换，零溢出 |
| `populated-home-390.png` | `/` | `390×844` | 浅色 | 移动端高密度列表与分页，零溢出 |
| `populated-home-320.png` | `/` | `320×568` | 浅色 | 320px 小屏标题换行与分页操作可达，零溢出 |
| `populated-thread-1440.png` | `/t/941000003001` | `1440×900` | 浅色 | 双栏详情、`楼主`/`Lv.9` 标识、独立代码块工具栏、`#1-#6` 楼层区间、关联抽奖卡 |
| `populated-giveaways-page2-1440.png` | `/giveaways?page=2` | `1440×900` | 浅色 | 28 条抽奖第 2 页（4 条，`2 / 2`），展示全部 4 种参与方式中文标签（已点拒 Cookie 无遮挡） |
| `populated-search-1440.png` | `/search?q=PostgreSQL` | `1440×900` | 浅色 | 访客私密态规范提示，无内部引擎名或开发术语 |
| `populated-ruling-1440.png` | `/ruling` | `1440×900` | 浅色 | 25 条公开裁决第 1 页（`1 / 2`），中文「确认违规」「已驳回」「治理裁决」（已点拒 Cookie 无遮挡） |
| `populated-rankings-1440.png` | `/rankings` | `1440×900` | 浅色 | 统计范围显示「全部时间」，无 `1970-01-01`（榜单需周期快照生成后填充成员行） |

## 三、站长后台与正式交接截图（3 张，临时会话已吊销）

| 文件名 | 路由 | 视口 | 主题 | 状态与核验要点 |
| --- | --- | --- | --- | --- |
| `populated-admin-overview-1440.png` | `/admin` | `1440×900` | 浅色 | 实时统计与备份健康卡（样本年龄 `6m`、可保证 RPO `6.0h / 无 WAL`、异机 `PENDING` 与口径说明） |
| `populated-admin-legal-1440.png` | `/admin/legal` | `1440×900` | 浅色 | 7 份中英文草稿均显式标注「缺 X 项变量」并禁用发布按钮，提供自动填充中文模板与渲染预览 |
| `populated-owner-security-1440.png` | `/settings/security` | `1440×900` | 浅色 | 6 步「站长正式交接检查清单」、Mailpit 环境提示、MFA 无缝重绑与重生成 10 枚恢复码入口 |
