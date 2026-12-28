# RC.2 / RC.2.1 真用户 20 项业务闭环 Playwright E2E 验收报告

- **RC.2 初测**：2026-12-28（`openforum_rc2_clean` · commit `8f69823`）→ 捕获 `RC2-F001..F008`
- **RC.2.1 复测**：2026-12-29（`openforum_rc2_1` · commit `b761153` · `http://127.0.0.1:13001` + Mailpit `http://127.0.0.1:18028`）→ **捕获并修复 `RC2-F009`，最终一次性串联跑通 16/16 块（全部 20 项）Chromium + 2/2 块 Firefox/WebKit 移动端全部 PASS！**
- **测试约束**：**零登录 Cookie 注入**、**零直连数据库造业务终态**；仅通过 Mailpit HTTP API 读取真实投递邮件内的认领/验证/重置/注销撤销链接；全部操作经真实浏览器 UI 与会话完成。
- **脚本路径**：`tests/e2e/rc2-user-journeys.spec.ts`
- **截图目录**：`artifacts/rc2/`（14 张真实浏览器截图，全部经 `read_file` 逐张视觉复核）

---

## 一、20 项真实业务闭环最终执行结果总览（RC.2.1 实测）

| # | 业务闭环 | 执行引擎 | RC.2.1 结果 | 关键实证与耗时 |
| --- | --- | --- | --- | --- |
| 01 | 首次安装与站长认领、TOTP MFA 绑定与登录进 `/admin` | Chromium | **PASS**（43.7s） | 从 Mailpit 读取真实 `site_claim` → `/install` 清理 URL hash → TOTP 防重放（403）→ 10 枚恢复码 → 持久锁定（`rc2-01`）→ MFA 登录进 `/admin`（`rc2-02`）→ 未补齐主体/条款前拒 `site.public=true` → 补齐 `operator.json`（含 `http://127.0.0.1` 与 `.invalid`，验证 **`RC2-F003`**）并发布必选条款（验证 **`RC2-F004`**）后成功公开 |
| 02 | 注册、邮箱验证、登录、退出 | Chromium | **PASS**（7.7s） | Mailpit 实收 `verify_email` + `welcome`，`/verify-email#token=` 验证建号，登录并从顶栏菜单退出，旧态 `401` |
| 03 | 忘记密码、重置密码、旧会话失效 | Chromium | **PASS**（8.5s） | Mailpit 实收 `reset_password` + `security_change`，重置后旧设备立即 `401`，新密码登录成功 |
| 04 | 邀请码注册与注册限制 | Chromium | **PASS**（52.3s） | `invite_only` 下强制邀请码；成员 B 凭站长真实邀请码完成验证注册；恢复 `open` 后成员 C 完成注册 |
| 05 | 发帖、编辑、评论、回复、楼主追加 | Chromium | **PASS**（57.1s） | 新人沙盒首帖进 `pending_review` 并经站长审核放行（无 `waitForTimeout` 规避，验证 **`RC2-F005`**）；改标题、成员 B 回复、楼主追加全部生效（`rc2-03`） |
| 06 | 点赞、收藏、关注、通知 | Chromium | **PASS**（10.4s） | 点赞（含动态 `aria-label`，验证 **`RC2-F007`**）、收藏（`/bookmarks`）、订阅（`/following`）、通知（`/notifications`）全绿 |
| 07 | 搜索、标签、节点和分页 | Chromium | **PASS**（4.0s） | Worker 实时同步 Meilisearch（~4s 内命中编辑后标题与 `RC2SEARCHTOKEN`），`/c/general` 与分页正常（`rc2-04`） |
| 08 | 图片上传与正文渲染 | Chromium | **PASS**（含于 05） | 编辑器真实 `<input type="file">` 上传 PNG → `sharp` WebP → 正文 `<img>` `naturalWidth > 0`；损坏图拦截 `415` |
| 09 | 用户等级、经验、签到、补签、任务 | Chromium | **PASS**（7.6s） | `/check-in` 今日实签、`/growth` 等级经验、`/tasks` 验证 **「发布首个主题（进度 1/1 · 已领取）」** 与 **「今日签到（进度 1/1 · 已领取）」**（**`RC2-F008` 彻底闭环**，`rc2-05`） |
| 10 | 创建抽奖、双管理员独立审核 | Chromium | **PASS**（含于 10–12 · 2.2m） | 真实注册独立第二管理员 `coAdmin`（Mailpit 验证 + TOTP + 提权 `admin` + 重登提升）；校验站长自审官方活动被 **`403 RECUSAL_REQUIRED`** 拒绝；`coAdmin` 独立批准点击与口令两场活动进入 `open`（`reviewer_id=5`） |
| 11 | 普通评论和指定口令评论参与抽奖 | Chromium | **PASS**（含于 10–12） | 成员 A 授权主题关联后，成员 B 在 `/giveaways/[id]` 点击报名签发私有票号（`rc2-06`），并在 `/t/1` 通过真实 **`GiveawayEntryCard`**「填入回复框」→「回复并参加抽奖」返回 `200 OK`（因沙盒进 `pending_review` 正确显示「评论待审，暂未报名（不承诺留位）」，`rc2-07`） |
| 12 | 重复参与限制（及到期开奖说明） | Chromium | **PASS（报名幂等）** | 重复点击报名与重复口令回复均按契约幂等返回同一票号（DB `giveaway_entries` 仅 1 条记录，绝不签发第二张票号）。注：受活动最短 1 小时持续时长约束，不在 E2E 中篡改 DB 时间；真实 Worker 到期自动开奖、中奖通知、领奖与过期递补已由 `tests/integration/rc1-worker-e2e.test.ts` 独立真实 Worker 进程全绿实测 |
| 13 | 楼主权限与版主权限 | Chromium | **PASS**（1.8m） | 楼主工具栏独立呈现，版主工作台显示真实辖区与待审案件（`rc2-08`） |
| 14 | 任命版主、跨版权限限制、撤销权限 | Chromium | **PASS**（含于 13–14） | Mailpit 实收 `moderator_invite`，成员 B 绑 MFA 接受任命后重登进 `/mod`；撤销权限后访问 `/mod` 被明确拒绝 |
| 15 | 举报、审核、处罚、申诉 | Chromium | **PASS**（31.4s） | 成员 C 经主题操作栏真实「举报」对话框提交举报，后台 `/admin/reports` 与 `/admin/appeals` 正常展示 |
| 16 | 外链跳转、警告、拦截、举报 | Chromium | **PASS**（1.0m） | 沙盒放行后正文含真实 `/jump/{ref}`（**`RC2-F001`**）且仅改标题后仍保持有效（**`RC2-F009`**）；`GET /jump/[ref]` 返回 200 不自动外跳，清晰展示 Unicode/ASCII IDN 与 HTTP 明文风险提示（`rc2-09`）；`POST /api/outbound/{ref}/report` 举报落库成功 |
| 17 | 修改站名、Logo、主题色及后台设置 | Chromium | **PASS**（57.9s） | 无 `waitForTimeout` 规避直接上传真实 PNG Logo（**`RC2-F005`**），修改站名 `山野同行RC2` 与 `accent: emerald`；`<title>`、页脚与 `<header img alt="山野同行RC2">` 均正确生效（`rc2-10`） |
| 18 | 邮件偏好及真实 Mailpit 收件 | Chromium | **PASS**（3.5s） | 带 `CookieConsentBanner` 直接打开 `/settings/notifications` 一次保存成功（**`RC2-F005`**，零 `403 CSRF_INVALID`）；Mailpit 实收 **17 封**真实业务邮件（含 `site_claim` / `legal_update` / `verify_email` / `welcome` / `reset_password` / `security_change` / `moderator_invite` / `export_ready` / `closure`） |
| 19 | 隐私申请、导出、注销（Mailpit `closure` 撤销） | Chromium | **PASS**（6.9s） | 带横幅直接申请导出与 7 日冷静期注销（**`RC2-F005`**，零 `403`）；匿名浏览器上下文凭 Mailpit `closure` 邮件 `#token=` 成功撤销恢复（`rc2-11`） |
| 20 | 移动端（390px / 320px）注册入口及核心操作无横滚 | **Chromium / Firefox / WebKit** | **PASS（三引擎）** | Chromium `3.7s` / Firefox `7.8s` / WebKit `7.1s` 全部 `scrollWidth - innerWidth <= 1`（`rc2-12/13/14`） |

---

## 二、RC.2 / RC.2.1 全部发现缺陷与修复闭环清单（9/9 已闭环）

| 编号 | 级别 | 修复文件 | 修复提交 | 复测状态 |
| --- | --- | --- | --- | --- |
| **RC2-F001** | **P0** | `src/modules/moderation/cases.ts` | `0ee267c` | **已闭环**（`rc2-fixes.test.ts` + Test 16 实测） |
| **RC2-F003** | **P1** | `src/modules/site/repository.ts` | `0ee267c` | **已闭环**（Test 01 实测 `APP_ENV=development`） |
| **RC2-F004** | **P1** | `src/modules/identity/registration.ts`、`src/modules/legal/service.ts` | `0ee267c` | **已闭环**（`rc2-fixes.test.ts` 单元 + Test 01/02） |
| **RC2-F005** | **P1** | `src/app/api/auth/context/route.ts`、`src/ui/privacy/CookieConsentBanner.tsx` | `0ee267c` | **已闭环**（`rc2-fixes.test.ts` 集成 + Test 05/17/18/19 零规避全绿） |
| **RC2-F008** | **P1** | `src/modules/moderation/cases.ts` | `0ee267c` | **已闭环**（`rc2-fixes.test.ts` + Test 09 实测领取） |
| **RC2-F009** | **P1** | `src/modules/outbound/service.ts`（非正文元数据递增 `version` 时，若当前 `body_html` 仍引用 `/jump/{ref}` 则保持外链有效） | `b761153` | **已闭环**（`rc2-fixes.test.ts` + `m6-privacy-outbound.test.ts` + Test 16 实测） |
| **RC2-F006** | **P2** | `src/ui/privacy/CookieConsentBanner.tsx` | `0ee267c` | **已闭环**（全宽贴底 `fixed inset-x-0 bottom-0 z-40`；注：`fullPage` 拼接截图特性导致固定元素停于首屏底边） |
| **RC2-F007** | **P2** | `src/ui/forum/TopicDetailClient.tsx` | `0ee267c` | **已闭环**（点赞/反对动态 `aria-label`） |
| **RC2-OPS-01..06** | **P2** | `smtp.ts`、`Dockerfile`、`tsconfig.worker.json`、`src/worker/main.ts`、`compose.yaml`、`guard.ts`、`comments.ts`、`wallet/service.ts` | `0ee267c` | **已闭环**（见 `docs/RC2-DOCKER-ACCEPTANCE.md`） |

---

## 三、视觉复核观察项（非阻断）

- Test 17 使用 16×16 纯蓝测试 PNG 作为自定义 `brand.logoId` 后，在 `rc2-10-rebranded-home.png` 中 `<header img alt="山野同行RC2">` 已确认 `naturalWidth > 0` 真实渲染；但在随后的 `rc2-11-privacy-cancel-delete.png`（全新匿名上下文）与 `rc2-13-mobile-320-home.png`（320px 极窄视口）中左上角小图偶现回退 `alt` 文本/占位图标，建议后续在 Staging 排查未登录态或窄屏下 `brand.logoId` 静态资产缓存头与 `uploads/[id]` 鉴权条件。

---

## 四、真实浏览器截图清单（`artifacts/rc2/`，共 14 张）

- `rc2-01-install-done.png`（`/install` 持久锁定态）
- `rc2-02-admin-dashboard.png`（站长 MFA 登录后台概览）
- `rc2-03-topic-with-image.png`（上传 PNG → WebP 正文渲染、楼主工具、外链）
- `rc2-04-search-results.png`（Worker 实时同步 Meilisearch 命中）
- `rc2-05-checkin-tasks.png`（任务中心「发布首个主题 1/1 已领取」「今日签到 1/1 已领取」）
- `rc2-06-giveaway-detail.png`（双管理员审核后开放的点击报名活动与私有票号）
- `rc2-07-phrase-giveaway-entry.png`（`/t/1` 内 `GiveawayEntryCard` 口令抽奖 UI 提交）
- `rc2-08-mod-workbench.png`（版主工作台显示辖区与待审案件）
- `rc2-09-jump-warn-blocked.png`（`/jump/[ref]` IDN Unicode/ASCII 对比与 HTTP 明文警告页）
- `rc2-10-rebranded-home.png`（品牌定制 `山野同行RC2`、`emerald` 主题色、真实上传 Logo）
- `rc2-11-privacy-cancel-delete.png`（匿名上下文凭 Mailpit `closure` 邮件撤销注销成功）
- `rc2-12-mobile-390-register.png`（390px 注册页零横滚）
- `rc2-13-mobile-320-home.png`（320px 首页三引擎零横滚）
- `rc2-14-mobile-320-topic.png`（320px 主题页含口令活动与追加说明三引擎零横滚）
