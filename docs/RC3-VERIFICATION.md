# OpenForum v1.2 · RC.2.2 CI 修复与 RC.3 UI/UX 全面整改验收报告

- **执行日期**：2026-12-29（Asia/Shanghai）
- **开发分支**：`fix/rc22-ci-brand`（基于 `main` = `origin/main` = `55b95044ffde442f4a9294df1a5a1f407c1f1562`）
- **远端操作状态**：**仅本地提交，未推送远端、未合并 `main`、未创建 PR、未部署生产环境**
- **原开发资源保护**：既有 `openforum-postgres` / `openforum-redis` / `openforum-meilisearch` / `openforum-mailpit` 容器与原卷全程零触碰；仓库模板 `legal/operator.json` 保持全 `null` 未签署；`artifacts/rc2/` 原 14 张截图完整保留未覆盖。

---

## 一、提交清单（分支 `fix/rc22-ci-brand`）

| 提交哈希 | 范围 | 说明 |
| --- | --- | --- |
| `9762486` | RC.2.2 | 统一 PG 三角色空库引导脚本 `ops/db/bootstrap-ci-db.sh`、消除集成测试硬编码端口、重构 `.github/workflows/ci.yml` 与 `playwright.config.ts` |
| `b2e3fba` | RC.3.1 | 品牌素材 `asset_links` 绑定与权限实时校验、修复 `authorizeAndReadAsset` 早退误判、升级 `AppearanceView` 4 槽位可视化上传管理与 `SiteBrand` 状态重置 |
| `a8ff9f2` | RC.3.2 | 新增共享中文字典 `src/ui/giveaways/labels.ts`、详情/卡片权威参与计数同步、私有票号去重仅展示一次 |
| `96c3f39` | RC.3.3 | 版主工作台全中文 + 辖区可见标题/安全纯文本摘要 + 修复未定义 CSS 变量、后台总览三分组中性零值、后台侧栏按业务分组折叠 |
| `48caebf` | RC.3.4 | 单页隐藏无效翻页与 `1 / 1`、空回复隐藏虚假 `#1–#30`、320/390px 顶栏登录注册直达、Cookie 横幅动态底距留白防遮挡、React 19 派生状态清理 |
| `e582490` | RC.3.5 | 补充空回复右侧栏楼层区间隐藏、极窄屏顶栏精简、`AppearanceView` 历史素材摘要与加载序修正、`/login` 品牌统一、`.github/workflows/ci.yml` 临时测试占位主体、RC.3 专项 E2E 套件（`rc3-experience-and-a11y.spec.ts` / `rc3-cross-engine.spec.ts`） |
| `c55b5d5` | RC.3.6 | 新增 12 张 `artifacts/rc3/*.png` 截图、更新 `artifacts/2026-12-28/06-login-desktop.png`、`docs/RC3-VERIFICATION.md` 与 `STATUS.md` |
| *(本提交)* | RC.3.7 | 补齐 `qa/cases.csv` / `qa/extended.csv` / `qa/roles-draw.csv` RC.3 证据链、细化本报告测试覆盖边界与 Staging 准备清单 |

---

## 二、RC.2.2（GitHub Actions #2 失败修复）

### 根因与修复
1. **PostgreSQL 角色缺失（远端 run `52398522938` 失败根因）**：`integration` 与 `e2e` 直接使用裸 `postgres:16-alpine`，未执行 `ops/db/init-roles.sql`，导致 `pnpm db:migrate` 报错 `role "openforum_app" does not exist`；同时将 `DATABASE_URL` 错配为超级用户。
   - **修复**：新增可执行脚本 [bootstrap-ci-db.sh](file:///d:/Project/www.hellopit.com/ops/db/bootstrap-ci-db.sh)（LF 换行，复用 `ops/db/init-roles.sql`），为任意库名幂等创建 `openforum_migrator` / `openforum_app` / `openforum_cleaner` 并注入随机临时口令；增加 `--verify-post-migrate` 校验三角色身份、业务表读权限、拒绝写 `_openforum_migrations`、拒绝改删不可变表 `audit`/`entries`、拒绝 `public` DDL。
2. **YAML 长纯数字密钥解析隐患与缺少随机密钥**：原 `ci.yml` 顶层写死未加引号的 `0000...` / `1111...` / `2222...`。
   - **修复**：各 Job 按次用 `openssl rand -hex 32` 生成临时密钥并用 `::add-mask::` 脱敏写入 `$GITHUB_ENV`，同时补充 `UPDATER_INTERNAL_SECRET`、`BACKUP_ENCRYPTION_KEY` 与显式 `POSTGRES_USER` / `POSTGRES_PASSWORD`（隔离复现抓出 `m7-ops-updater.test.ts` 与 `rc1-updater-e2e.test.ts` 依赖该变量连接超管）。
3. **集成测试硬编码端口与缺少依赖服务**：`m2-install-mail.test.ts` 与 `rc1-worker-e2e.test.ts` 硬编码 `8027`/`1027`/`7702`；`m6-search-seo.test.ts` 在 Meilisearch 不可达时静默跳过。
   - **修复**：改为环境优先并保留本地默认兼容值；在 `CI=true` 时缺失关键依赖直接报错；`ci.yml` `integration` 与 `e2e` 补齐 `getmeili/meilisearch:v1.60.2` 与 `axllent/mailpit:v1.21.8` 及健康等待。
4. **E2E 环境变量与两阶段隔离**：
   - 修复 `ci.yml` 中 `STORAGE_ROOT` → `UPLOAD_DIR`；补齐 `.next/standalone/` 所需 `mail/`、`legal/`、`contracts/` 拷贝。
   - `playwright.config.ts` 支持 `E2E_EXTERNAL_SERVER=1` 禁用内置 `webServer`，避免端口冲突。
   - `e2e` 拆分为 **阶段 1（`openforum_e2e_fixtures` 跑 `01..04.spec.ts`）** 与 **阶段 2（独立未认领库 `openforum_e2e_journeys` 启动真实 Worker + Web + `pnpm site:claim` 跑 `rc2-user-journeys.spec.ts`）**，仅向 `.next/standalone/legal/operator.json` 运行副本写入标注 `CI Test Only` 的测试占位主体（仓库模板 `legal/operator.json` 保持全 `null`）。
5. **远端 CI 状态（诚实标注）**：**原运行 #2（`52398522938`）失败；修复已在本地隔离 Linux 容器中完整复现通过，待用户授权推送远端后触发 Actions 复验。**

---

## 三、RC.3 UI/UX 与业务体验整改摘要

### 3.1 品牌素材从上传到访客可见（§2.1）
- **根因**：`uploadImageAsset` 初始将素材置为 `quarantined` 且无 `asset_links`；发布 `brand` 配置时未同步 `asset_links` 与 `ready` 状态，导致除上传者本人外所有人读取返回 `404`。
- **修复**：
  - `PgSiteRepositoryTx.syncBrandAssetLinks`（[repository.ts](file:///d:/Project/www.hellopit.com/src/modules/site/repository.ts)）在 `draft`/`publish`/`revert` 三分支同事务按 4 个槽位（`logo`/`dark_logo`/`icon`/`og`）维护 `asset_links`：仅清理当前 `settings` 修订行关联（保留历史修订引用）、禁止将普通成员私密附件借道绑入 `brand`（403）、支持另一位管理员发布/回退、`publish`/`revert` 时将 `quarantined` 升级为 `ready`。
  - `isLinkVisibleToViewer("brand")`（[service.ts](file:///d:/Project/www.hellopit.com/src/modules/media/service.ts)）实时查 `settings.state`：`published` 全员可读，`draft`/`archived` 仅管理员/所有者可读（访客/普通成员 404）；并修复多链接遍历时先命中草稿/归档引用即早退误判 `isPublic=false` 的隐蔽缺陷。
  - `GET /api/uploads/[id]` 区分公开品牌图 `public, max-age=60, must-revalidate` 与非公开图 `private, no-store`。
  - [SiteBrand.tsx](file:///d:/Project/www.hellopit.com/src/ui/brand/SiteBrand.tsx) 改为按 URL 记录失败态（纯派生，消除 `react-hooks/set-state-in-effect` 告警），换图自动重置。
  - [AppearanceView.tsx](file:///d:/Project/www.hellopit.com/src/ui/admin/views/AppearanceView.tsx) 升级为 4 槽位可视化上传管理（文件选择、真实上传、明暗底衬预览、替换、单槽移除、草稿隔离提示、`await load()` 后再弹出成功提示、历史修订附带 `Logo #N` / `图标 #N` 摘要与一键回退）。
- **验证**：集成测试 [rc3-brand-assets.test.ts](file:///d:/Project/www.hellopit.com/tests/integration/rc3-brand-assets.test.ts) 全链路通过（1/1）；真浏览器 E2E 验证上传→发布蓝标→草稿绿标访客 404→发布绿标→精确回退蓝标→无 Cookie 访客明暗/320px/390px 明确断言 `src` 含蓝标且 `naturalWidth > 0`。

### 3.2 抽奖计数同步、文案中文化与票号去重（§2.2）
- **根因**：详情页头部状态与人数在服务端静态渲染，客户端报名/退出后未同步；状态栏与 `role="status"` 重复拼接同一票号；存在 `open`/`button` 等英文原始键值。
- **修复**：新增共享中文字典 [labels.ts](file:///d:/Project/www.hellopit.com/src/ui/giveaways/labels.ts) 统一全站列表、详情、主题卡片与后台视图；[GiveawayDetailClient.tsx](file:///d:/Project/www.hellopit.com/src/ui/giveaways/GiveawayDetailClient.tsx) 接管受控头部，报名/退出后立即拉取服务端权威详情与参与状态并 `router.refresh()`；私有票号仅在本人结果卡片显示一次；[GiveawayEntryCard.tsx](file:///d:/Project/www.hellopit.com/src/ui/giveaways/GiveawayEntryCard.tsx) 同步权威计数与票号去重。
- **验证**：Chromium 真用户 E2E 验证两步邮箱验证注册 → 按钮抽奖 `0→1→刷新1→退出0`、票号严格只出现 1 次、列表同步 `0 / 50`、全中文无 `open`/`button`；评论抽奖验证「仅回复」不入池（`0 / 50`）、新注册会员沙盒评论待审不入池（`0 / 50` 并清晰提示）。

### 3.3 版主工作台、后台总览与侧栏分组（§2.3）
- [workbench.ts](file:///d:/Project/www.hellopit.com/src/modules/moderators/workbench.ts) 与 [ModWorkbenchClient.tsx](file:///d:/Project/www.hellopit.com/src/ui/moderation/ModWorkbenchClient.tsx)：前后端统一中文映射（`risk_topic`→「主题待审核」、`report_topic`→「主题举报」、`open`→「待处理」等），仅在版主辖区范围内返回可见主题标题与 ≤100 字纯文本脱敏摘要及下一步操作提示；修复未定义 CSS 变量（`--accent-soft` / `--accent-text` / `--radius-card`）。
- [OverviewView.tsx](file:///d:/Project/www.hellopit.com/src/ui/admin/views/OverviewView.tsx)：移除重复「下钻」徽章，拆为「待处理」「社区动态」「系统运行」三分组；零值中性、仅真实积压/异常 `>0` 柔和警示；严格区分 `0` 与「暂不可用」。
- [AdminShell.tsx](file:///d:/Project/www.hellopit.com/src/ui/layout/AdminShell.tsx) 与 [AdminLayoutShell.tsx](file:///d:/Project/www.hellopit.com/src/ui/admin/AdminLayoutShell.tsx)：按 `ADMIN_NAV_GROUPS` 分组折叠/展开（`aria-expanded`/`aria-controls`），路由切换自动展开当前分组（纯派生无 effect 警告）。

### 3.4 论坛阅读、分页、空态、移动端与品牌登录页（§2.4）
- [DualPagination.tsx](file:///d:/Project/www.hellopit.com/src/ui/primitives/DualPagination.tsx)：单页（`safeTotal <= 1`）隐藏 `top` 与 `bottom` 无效翻页控件及 `1 / 1`。
- [src/app/t/[id]/page.tsx](file:///d:/Project/www.hellopit.com/src/app/t/[id]/page.tsx)：空回复（`topic.floors.length === 0`）时同时隐藏标题区与右侧栏两处虚假 `#1–#30`。
- [SiteHeader.tsx](file:///d:/Project/www.hellopit.com/src/ui/layout/SiteHeader.tsx) & [ForumShell.tsx](file:///d:/Project/www.hellopit.com/src/ui/layout/ForumShell.tsx)：320px/390px 移动端登录与注册入口均直接可达；将极窄屏次要图标收进移动抽屉，保证 390px 站名完整显示零截断。
- [CookieConsentBanner.tsx](file:///d:/Project/www.hellopit.com/src/ui/privacy/CookieConsentBanner.tsx) & [SiteFooter.tsx](file:///d:/Project/www.hellopit.com/src/ui/layout/SiteFooter.tsx)：通过 `ResizeObserver` 动态维护 `--of-cookie-banner-offset`，页脚留出等高 `padding-bottom`，未选择 Cookie 偏好时也能完整滚到底部操作页脚与回复按钮；修复未定义 `hover:bg-[var(--surface-2)]`。
- [src/app/login/page.tsx](file:///d:/Project/www.hellopit.com/src/app/login/page.tsx)：接入 `getPublicSiteBrand()` 与 `SiteBrand` 并修复旧 CSS 变量名，展示动态「登录 {brand}」。

---

## 四、实测命令与结果汇总

| 类别 | 命令 / 场景 | 实测结果 |
| --- | --- | --- |
| 契约校验 | `pnpm verify:contracts` | PASS（180 paths / 210 ops / 16 settings / 0 conflicts / 0 `z.any()`） |
| 类型检查 | `pnpm typecheck` | PASS（0 errors） |
| 代码规范 | `pnpm lint` | PASS（0 errors, 0 warnings） |
| 单元测试 | `pnpm test` | PASS（23/23 files, 187/187 tests） |
| 生产构建 | `pnpm worker:build && pnpm updater:build && pnpm build` | PASS（0 errors） |
| PG 引导与迁移 | 隔离 Linux PG 执行 `bootstrap-ci-db.sh` + 双次 `db:migrate` + `--verify-post-migrate` + 双次 `db:seed` | PASS（3 角色非超管边界生效、双次迁移 0 applied/3 skipped、双次 seed 全 0 新增） |
| 集成测试 | `pnpm test:integration`（含 `rc1-worker-e2e`、`rc1-updater-e2e`、`m7-ops-updater`、`m2-install-mail`、`m6-search-seo`） | PASS（19/19 files, 102/102 tests, 0 skipped） |
| RC.3 品牌集成 | `vitest run tests/integration/rc3-brand-assets.test.ts` | PASS（1/1） |
| Chromium RC.3 | `playwright test tests/e2e/rc3-experience-and-a11y.spec.ts --project=chromium` | PASS（3/3, 2.8m） |
| Firefox RC.3 | `playwright test tests/e2e/rc3-cross-engine.spec.ts --project=firefox` | PASS（1/1） |
| WebKit RC.3 | `playwright test tests/e2e/rc3-cross-engine.spec.ts --project=webkit` | PASS（1/1） |
| Chromium 01–04 | `01-matrix-compat` / `02-responsive-x038` / `03-theme-a11y-offline` / `04-rebrand-and-screenshots` | PASS（9/9 + 2/2 = 11/11；`04` 更新 320px 注册可见断言与 `/login` 品牌显示后全绿） |
| Docker Compose | `docker compose --profile dev --profile app --profile updater config --quiet` | PASS |
| 3-Target Build | `docker build --target web / worker / updater` | PASS（全部 3 目标构建成功，临时镜像与隔离容器/网络已清理，原 4 容器健康运行） |

---

## 五、`artifacts/rc3/` 截图清单与人工视觉复核

| 截图 | 复核结论 |
| --- | --- |
| `rc3-01-admin-overview-grouped.png` | PASS：三分组（「待处理/社区动态/系统运行」）、无重复「下钻」、零值中性、「最近备份间隔：暂不可用」、侧栏分组折叠清晰 |
| `rc3-02-mod-workbench.png` | PASS：选中「举报 1」高亮清晰；列表与详情全中文（「主题举报」「待处理」），显示可见主题标题/摘要/下一步提示及回避黄框提示 |
| `rc3-03-admin-appearance-uploader.png` | PASS：4 个上传槽位明暗衬底预览清晰，右侧实时预览与发布历史（含修订号/状态/素材摘要）完整 |
| `rc3-04-guest-home-light-cookie-clear.png` | PASS：无 Cookie 访客端正确渲染回退后的蓝色自定义 Logo（`naturalWidth > 0`），单页无 `1 / 1`，Cookie 横幅不遮挡页脚 |
| `rc3-05-guest-home-dark.png` | PASS：深色模式对比度舒适、未上传深色 Logo 时优雅回退几何标 + 站名 |
| `rc3-06-guest-home-320.png` | PASS：零横滚，登录与注册按钮完整可见（320px 深色回退长站名截断为 `Ope...` 属极窄屏安全截断，可操作） |
| `rc3-07-guest-home-390.png` | PASS：390px 蓝标、主题切换、登录与注册完整排布，零截断零横滚 |
| `rc3-08-empty-replies-topic.png` | PASS：标题区与右侧栏均彻底移除虚假 `#1–#30`，空回复引导清晰 |
| `rc3-09-giveaway-entered.png` | PASS：全中文「官方活动/报名中/点击报名」，顶部实时 `已参与 1 / 50`，私有票号仅在本人结果卡片出现 1 次 |
| `rc3-10-giveaway-withdrawn.png` | PASS：退出后顶部实时回退 `已参与 0 / 50`，状态提示清晰 |
| `rc3-11-giveaways-list.png` | PASS：全中文徽章，参与计数 `0 / 50` 与详情页一致 |
| `rc3-12-giveaway-comment-entry.png` | PASS：新用户沙盒评论待审时清晰提示「评论待审，暂未报名（不承诺留位）」，顶部严格保持 `0 / 50` |

> 说明：原 `artifacts/rc2/` 14 张截图完整保留未覆写。`06-login-desktop.png`（`artifacts/2026-12-28/`）已同步复核：品牌标 +「返回社区」+「登录 OpenForum」统一克制。

---

## 六、验证边界、待远端复验与 Staging 准备清单

### 明确区分（实测覆盖 vs 覆盖边界）
- **已通过本地隔离真实环境验证**：
  - 静态与构建：`verify:contracts`、`typecheck`、`lint`（0/0）、23/23 单元测试、`worker`/`updater`/`web` 三端生产构建、3-target Docker build。
  - 数据库与集成：CI 引导脚本与双次迁移/seed、19/19 原集成测试（102/102，0 skipped）+ 1/1 品牌素材集成测试（含跨管理员发布/回退与 403 私密图防越权）。
  - Chromium 真浏览器：`01..04.spec.ts`（11/11）+ `rc3-experience-and-a11y.spec.ts`（3/3，含后台上传/发布/草稿隔离/回退、两步注册邮箱验证、按钮抽奖 `0→1→刷新1→退出0`、票号去重、普通回复与沙盒待审评论不入池 `0/50`、版主工作台、后台总览三分组与侧栏折叠、320/390/768/1024/1440px、明暗、Cookie 不遮挡）。
  - Firefox & WebKit 真浏览器：`rc3-cross-engine.spec.ts`（均 1/1 PASS，覆盖访客品牌图解码、单页无 `1 / 1`、未关 Cookie 横幅底部页脚可达、320/390px 移动注册入口与零横滚、抽奖列表全中文）。
  - 视觉复核：12 张 `artifacts/rc3/*.png` 新截图与更新后 `artifacts/2026-12-28/06-login-desktop.png` 均经人工逐张查看；原 `artifacts/rc2/` 14 张图完好保留。
- **本轮未重复执行的细分边界（诚实标注，避免过载或虚报）**：
  - `rc3-cross-engine.spec.ts`（Firefox & WebKit）**未覆盖**登录态下的抽奖报名退出、评论参与与版主工作台操作（该路径已在 Chromium `rc3-experience-and-a11y.spec.ts` 实测通过）。
  - `rc3-experience-and-a11y.spec.ts` 覆盖了 0 条与 2 条主题列表，**未覆盖** ≥20 条不同长度主题分页列表；评论抽奖未在浏览器 UI 内完成「创建抽奖 → 提审 → 第二管理员后台审核通过」与「审核通过待审评论后入池 1/50」（服务端、权限与 Worker 逻辑由 `tests/integration/m4-*`、`m5-*`、`rc1-worker-e2e.test.ts` 覆盖）。
  - `rc2-user-journeys.spec.ts` 未在 RC.3 收尾代码上重新全量串联跑一遍（已在 RC.2.1 跑通 16/16，本轮仅补充前置环境校验）。
- **待推送远端复验**：GitHub Actions（原 run #2 `52398522938` 失败，修复在本地分支 `fix/rc22-ci-brand`，待授权合并/推送后实测远端 4 Job 全绿）。
- **外部凭据仍为 `PENDING`（`M8-03` / `Q053` 保持未完成）**：Google OAuth、GitHub OAuth、Google One Tap、正式 SMTP、Cloudflare Turnstile、S3/R2、授权镜像仓库、真实运营主体签署（`legal/operator.json`）。

### 远端复验与 Staging 上线前准备清单

1. **远端 CI 复验门禁**
   - 用户审核并授权合并 `fix/rc22-ci-brand` → `main`、推送至 GitHub，确认 Actions 4 个 Job（`quality`、`docker`、`integration`、`e2e` Phase 1 & Phase 2）全部绿灯。**远端未通过前不得宣布可部署。**
2. **隔离域名与 HTTPS**
   - 使用独立 Staging 域名（如 `https://staging.<your-domain>`，与任何生产域名及数据隔离）。
   - 必须启用 HTTPS/TLS（`__Host-of_session` 等安全 Cookie 依赖 Secure 与无 Domain 前缀）。
   - 若启用 S3/R2 或 CDN，确保 `/api/uploads/[id]` 鉴权响应头（公开品牌图 `public, max-age=60, must-revalidate`；非公开/草稿/私人附件 `private, no-store`）不被边缘缓存强行覆盖。
3. **环境变量名称清单（切勿填入示例值或提交仓库）**
   - 应用与安全：`APP_URL`、`APP_ENV`、`APP_ENCRYPTION_KEY`、`SESSION_PEPPER`、`CSRF_SECRET`、`BACKUP_ENCRYPTION_KEY`、`UPDATER_INTERNAL_SECRET`
   - 数据库三角色：`POSTGRES_USER`、`POSTGRES_PASSWORD`、`MIGRATOR_DATABASE_URL`、`DATABASE_URL`（`openforum_app`）、`CLEANER_DATABASE_URL`（`openforum_cleaner`）
   - 缓存/搜索/存储：`REDIS_URL`、`MEILI_HOST`、`MEILI_MASTER_KEY`、`UPLOAD_DIR`（本地）或 `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_REGION`
   - 邮件：`SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`（或 `BOOTSTRAP_SMTP_URL`）
   - 第三方凭据（按需逐项启用并实测）：`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`、`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`、`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`
4. **第三方回调与授权来源路径清单**
   - Google OAuth 回调：`https://<staging-domain>/api/auth/oauth/google/callback`
   - GitHub OAuth 回调：`https://<staging-domain>/api/auth/oauth/github/callback`
   - Google One Tap 授权 JavaScript 来源：`https://<staging-domain>`
   - Cloudflare Turnstile 允许域名：`<staging-domain>`
5. **备份与回退方案**
   - 首次部署及每次升级前先用 `ops/backup` 生成 AES-256-GCM 加密 PG 快照与附件摘要清单，存入与主卷分离的安全位置。
   - 若启用受控在线升级（Updater），先在授权镜像仓库与独立受控 Updater 环境完成一次「候选镜像健康检查失败 → 自动回退旧版」演练，并确认维持 PG 兼容迁移规则。
   - 回退顺序：切换回上一个已验证镜像 tag → 必要时在全新隔离实例执行 `ops/restore` 校验 86 表与附件 SHA-256 → 人工核对发奖/隐私冻结标志后再解除维护模式。
6. **明确禁用项（安全与合规红线）**
   - 禁止在未由真实运营方填写并签署 `legal/operator.json` 且后台未发布必选法律条款前开启 `site.public=true`（严禁使用 CI/测试占位主体）。
   - 禁止向 Web 容器挂载 Docker Socket 或开放任意命令执行接口。
   - 禁止在共享数据库、生产数据库或真实邮箱上运行任何测试引导、清空或种子覆盖脚本。
   - 禁止在未提供真实凭据并完成实收/回调存证前将 Google/GitHub/One Tap/Turnstile/SMTP/S3/授权镜像标为 `PASS`。
   - 禁止跳过 `M8-03` / `Q053` 核验直接宣称全量外部集成就绪。

---

## 七、RC.3.8 最终补充验收、跨引擎登录态与新版全量评审截图

本轮在 `fix/rc22-ci-brand` 分支上补齐 RC.3 阶段标注的所有测试边界、修复人工视觉复核发现的 2 处后台中文化遗漏、产出 50 张自然中文全量评审截图并完成 RC.4 Staging 部署准备文档。

### 1. 本轮新增与修复文件

- `.github/workflows/ci.yml`：
  - `docker` Job 的 `Validate compose config (all profiles)` 补充临时 `POSTGRES_PASSWORD`，消除无 `.env` 校验失败；
  - `e2e` Job 补装 `fonts-noto-cjk` 中文字体，统一 Phase 1 standalone 启动目录为 `(cd .next/standalone && ... node server.js)`，并对 Phase 1 / Phase 2 失败输出追加脱敏尾部 120 行 `$GITHUB_STEP_SUMMARY` 诊断摘要（不减弱任何测试或断言）。
- `src/ui/admin/format.ts`：`CASE_KIND_LABELS` 补齐 `risk_comment`、`risk_topic`、`turnstile_*`、`report_*`、`invite_review`、`topic_request` 等 10 项全中文枚举映射。
- `src/ui/admin/views/MailView.tsx`：邮件日志表格的模板列与状态列全中文化（如「重置密码」「版主任命邀请」「验证邮箱」「已接收」）。
- `src/ui/giveaways/GiveawayDetailClient.tsx`、`src/ui/giveaways/GiveawayEntryCard.tsx`：将 `router.refresh()` 包裹进 `React.startTransition(...)`，消除 Firefox 快速跳转中断 RSC 流触发的 `Error in input stream` 未捕获异常。
- `tests/e2e/rc38-comprehensive-and-screenshots.spec.ts`：覆盖 40 条自然中文主题（超单页 35 条容量）与分页、`reindex`、7 角色、双管理员审核口令抽奖、评论待审入池并生成 50 张 `artifacts/rc3-final/*.png`。
- `tests/e2e/rc38-cross-engine-auth.spec.ts`：补齐 Firefox & WebKit 登录态业务闭环（按钮抽奖报名/退出、普通回复、指定口令评论参抽、带 MFA 分区版主 `/mod` 真实驳回举报）。
- `tests/integration/rc38-giveaway-expiry.test.ts`：通过真实 `runGiveawaySchedulerTick(pool, { now })` + `createGiveawayConsumer` 验证 `open → frozen → drawn → round 1 offered + 通知 → expired → round 2 waitlist offered + 通知` 全闭环。
- `docs/RC4-STAGING-PREPARATION.md`：覆盖 Staging 服务器配置、Docker Compose、域名/HTTPS、PG 三角色迁移、Redis/Meili/Worker/Updater、OAuth/Turnstile/SMTP/R2、备份恢复升级回退、环境隔离及用户凭据清单（不操作真实服务器）。

### 2. RC.3.8 实测结果

| 测试项 | 范围 / 命令 | 结果 |
| --- | --- | --- |
| 真实用户 20 项闭环全量重跑 | `tests/e2e/rc2-user-journeys.spec.ts`（独立隔离库 `openforum_rc38_journeys` + 真实 standalone Web + 真实 Worker，Chromium，零 Cookie 注入/零直改 DB） | **PASS（16/16 块 / 全部 20 项闭环，10.1m）** |
| 40 主题分页 + 双管理员审核 + 50 截图 | `tests/e2e/rc38-comprehensive-and-screenshots.spec.ts`（独立隔离库 `openforum_rc38_final`，Chromium） | **PASS（1/1，8.9m；40 主题分页第 1/2 页、`reindex` 40/40 swapped、双管理员禁自审+二审通过）** |
| 抽奖开奖、过期与候补递补闭环 | `tests/integration/rc38-giveaway-expiry.test.ts` | **PASS（1/1，542ms；真实调度与消费者驱动）** |
| Firefox 登录态闭环 | `tests/e2e/rc38-cross-engine-auth.spec.ts --project=firefox --workers=1` | **PASS（1/1，34.8s；真实驳回 `cases#5`，0 pageerror / 0 console.error / 0 5xx）** |
| WebKit 登录态闭环 | `tests/e2e/rc38-cross-engine-auth.spec.ts --project=webkit --workers=1` | **PASS（1/1，34.5s；真实驳回 `cases#4`，0 pageerror / 0 console.error / 0 5xx）** |
| CI `e2e` Phase 1 本地等价复现 | 独立库 `openforum_rc38_fixtures` + `bootstrap-ci-db.sh` + 双迁移/双 seed + `openforum_app` standalone + `01..04.spec.ts` | **PASS（11/11，1.1m）** |
| 视觉人工复核 | `artifacts/rc3-final/` 共 50 张截图（索引见 `artifacts/rc3-final/README.md`），其中 27 张初始图 + 5 张修复后刷新图（`04`、`16`、`17`、`24`、`31`）逐张复核 | **PASS**（原 `artifacts/rc2/`、`artifacts/rc3/`、`artifacts/2026-12-28/` 完整保留未覆盖） |

### 3. 仍保持 `PENDING` 的外部边界

- Google OAuth、GitHub OAuth、Google One Tap、正式 SMTP、Cloudflare Turnstile、S3/R2、授权外部镜像仓库、真实运营主体签署（`legal/operator.json` 仍保持全 `null`）及真实 Staging 服务器部署继续保持 `PENDING`（对应 `M8-03` / `Q053` 与 `qa/provider-matrix.csv`）。
- 远端 GitHub Actions 最终状态以本批修复推送后 `fix/rc22-ci-brand` 分支对应 HEAD SHA 的运行结果为准。
