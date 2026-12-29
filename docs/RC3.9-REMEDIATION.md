# OpenForum v1.2 · RC.3.9 全面整改记录

- **执行日期**：2026-12-29（Asia/Shanghai）
- **基线分支与提交**：`fix/rc22-ci-brand`（基线 `261d9c615960435a03e81cb631288d3709d10696`）
- **执行分工**：
  - Wave A Worker 1（`rc39-infra-docs`）：容器字体、Compose 挂载、排行榜/楼层展示、E2E 强断言、Staging 文档与本整改记录
  - Wave A Worker 2（`rc310-frontend-ui`）：移动端代码块工具栏与全站前台 UI/UX 精修
  - Wave A Worker 3（`rc313-auth-mail-brand`）：敏感令牌默认隐藏、认证页、41 封邮件模板与品牌审查
  - Wave C：独立复核（脱敏截图、移动端代码块实测、Alpine 正式镜像中文 OG 渲染实测）

---

## 逐项整改清单（共 9 项）

| 编号 | 问题定位 | 负责方 | 修改文件 | 修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- |
| **#1** | `/reset-password` 与 `/verify-email` 从 `#token=` 读取后存在明文展示敏感令牌风险 | `rc313-auth-mail-brand`（RC.3.13） | `src/app/reset-password/ResetPasswordClient.tsx`、`src/app/verify-email/VerifyEmailClient.tsx` | 读取令牌后默认隐藏保护，不再以 `type="text"` 明文展示；手动输入模式使用 `type="password"` 并配显示/隐藏切换；保持既有 E2E 选择器兼容 | 代码待合并；**脱敏截图待 Wave C 独立复核填入** |
| **#2** | Alpine 正式 `web` 镜像缺少中文字体，导致 `satori` 渲染主题 OG 分享图时无法加载中文字形而回退纯色/图标图 | `rc39-infra-docs` | [Dockerfile](../Dockerfile)、[src/modules/seo/og.ts](../src/modules/seo/og.ts) | 在 `Dockerfile` 的 `web` 阶段添加 `RUN apk add --no-cache font-droid-nonlatin`（仅装于 `web`，不影响 `worker`/`updater` 体积）。已通过 `alpine:3.21` 与 `node:24-alpine`（Alpine `3.25.1`）实测核验精确路径为 `/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf`（4.3M），与 `FONT_CANDIDATES` 精确匹配 | 路径已实测核验；**Alpine 容器内中文 OG 渲染实测待 Wave C 独立复核填入** |
| **#3** | 移动端代码块复制按钮采用 `absolute top-2 right-2` 浮于 `<pre>` 上方，遮挡代码正文第一行 | `rc310-frontend-ui`（RC.3.10） | `src/ui/forum/TopicDetailClient.tsx`、`src/app/globals.css` | 重构 `ProseWithCopy`，封装带独立顶部工具栏的 `.of-code-block`（保留 `.code-block` 兼容类名），下方 `<pre>` 独占纯净横向滚动区 | 代码待合并；**移动端代码块实测待 Wave C 独立复核填入** |
| **#4** | 排行榜「全部时间」周期展示 `统计起点 1970-01-01`，对普通用户不友好 | `rc39-infra-docs` | [src/app/rankings/page.tsx](../src/app/rankings/page.tsx) | 当 `period === "all"` 或 `ranking.startDay === "1970-01-01"` 时展示 `统计范围：全部时间（${ranking.timezone}）`，其余周期（本周/本月）展示保持不变 | 待 `typecheck` / `eslint` 与 Wave C 页面截图复核 |
| **#5** | 主题详情页右侧「主题信息」与回复列表头部直接展示分页桶区间 `#floorStart–#floorEnd`，在「只看楼主」或不满一页时易造成虚标误解 | `rc39-infra-docs` | [src/app/t/[id]/page.tsx](../src/app/t/[id]/page.tsx) | 当 `topic.floors.length > 0` 时按本页实际首末楼层计算（`actualStart === actualEnd ? "#N" : "#M–#N"`）；在 `only_op` 且本页空态时保留稳定分页桶提示 `当前第 X 页区间 #start–#end 内楼主没有发言`，不破坏固定楼号分页规则（Q028/R004） | 待 `typecheck` / `eslint` 与 Wave C 页面复核 |
| **#6** | 评论参与抽奖与版主工作台 E2E 存在 `if (await ...isVisible().catch(() => false))` 静默跳过，且 `rc38-comprehensive-and-screenshots.spec.ts` 中版主工作台举报 tab 误用 `role="button"` 而非 `role="tab"`，存在假绿风险 | `rc39-infra-docs` | [tests/e2e/rc38-comprehensive-and-screenshots.spec.ts](../tests/e2e/rc38-comprehensive-and-screenshots.spec.ts)、[tests/e2e/rc38-cross-engine-auth.spec.ts](../tests/e2e/rc38-cross-engine-auth.spec.ts) | 将接受版主任命、`填入回复框`、`仅回复`、`我已阅读活动规则...`、`回复并参加抽奖`、移动端抽屉按钮、版主工作台 `role="tab"`「举报」/「查看案件」/「领取 15 分钟」/「驳回」等全部替换为 `await expect(...).toBeVisible({ timeout: 10_000 })` 强断言；跨引擎非口令模式按 `fx.commentGiveawayMode` 显式分支；仅保留 Cookie 横幅通用关闭辅助函数的条件检查 | 静态检查完成；**真浏览器重跑待 Wave C 复核** |
| **#7** | `compose.yaml` 中 `web` 与 `worker` 未挂载宿主机 `./legal/operator.json`，导致签署运营主体时无法通过只读挂载生效 | `rc39-infra-docs` | [compose.yaml](../compose.yaml) | 为 `web` 与 `worker` 均增加 `./legal/operator.json:/app/legal/operator.json:ro` 只读挂载；保持仓库模板 `legal/operator.json` 全 `null` 不动 | 无 `.env` `compose config --quiet` 自测校验 |
| **#8** | `docs/RC4-STAGING-PREPARATION.md` 存在本机绝对路径（相对路径规则已统一）、混杂宿主机与容器命令、未准确说明 `updater` 双网络拓扑与 `operator.json` 生效方式、CLI 命令引用不精确 | `rc39-infra-docs` | [docs/RC4-STAGING-PREPARATION.md](../docs/RC4-STAGING-PREPARATION.md) | 全部替换为仓库相对路径；明确区分「方案 A：容器内执行（仅需 Docker，使用 `postgres:16-alpine` + `Dockerfile` `builder` 阶段工具镜像）」与「方案 B：宿主机执行（Node 24 LTS + pnpm 10.7.1 + postgresql-client + openssl）」；准确说明 `updater` 双网络（`updater_net` internal + `app_net`）与 `127.0.0.1:9102` 绑定及 `web` 禁挂 Docker Socket；补齐 `operator.json` 编辑→只读挂载→重启→核验流程与严格 11 步初始化顺序；统一为 `pnpm reindex` / `pnpm reconcile` / `pnpm replay-deletions` | 文档审校完成（已 grep 确认零本机绝对路径残留） |
| **#9** | 综合视觉与容器实测复核（脱敏截图、移动端代码块无遮挡、Alpine `web` 正式镜像中文 OG 图实际渲染） | Wave C 独立复核 | [docs/RC3.14-FINAL-ACCEPTANCE.md](./RC3.14-FINAL-ACCEPTANCE.md)、[docs/RC3.12-COMMUNITY-VERIFICATION.md](./RC3.12-COMMUNITY-VERIFICATION.md) | 汇总本批全部修改后的真实容器构建与 E2E/截图验收结果，并同步修复终验检出的 P2/P3 中文标签细节（`not_selected`、`settingsFieldLabel` 前缀、`AuditView`/`JobsView` 副标题） | **PASS**（详见 `RC3.14-FINAL-ACCEPTANCE.md`） |

---

## Wave A Worker 1 自测记录

> 注：本段将在命令执行完成后据实更新；Wave C 独立复核项保持明确占位，绝不提前标记完成。

- **字体路径核验**：
  - `alpine:3.21`：`apk add --no-cache font-droid-nonlatin` → 存在 `/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf`
  - `node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f`（Alpine `3.25.1`）：`font-droid-nonlatin-20200215-r5` → 存在 `/usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf`（4.3M）
- **静态检查与 Compose 校验（2026-12-29 实测）**：
  - `pnpm typecheck`：本 Worker 独占文件 **0 错误**；全仓退出码 `2`，唯一报错为并发修改中的 `src/ui/auth/AuthShell.tsx(5,15): error TS2724`（`PublicSiteBrand` 未导出，归属 `rc313-auth-mail-brand`，待其收敛后由主控联测复验）
  - `pnpm exec eslint src/modules/seo/og.ts src/app/rankings/page.tsx "src/app/t/[id]/page.tsx" tests/e2e/rc38-comprehensive-and-screenshots.spec.ts tests/e2e/rc38-cross-engine-auth.spec.ts`：退出码 `0`（0 errors, 0 warnings）
  - `POSTGRES_PASSWORD=ci_pw MEILISEARCH_MASTER_KEY=ci_key docker compose --env-file NUL --profile dev --profile app --profile updater config --quiet`：退出码 `0`
  - 绝对路径扫描：`docs/RC4-STAGING-PREPARATION.md` 零本机绝对路径协议残留；`legal/operator.json` 保持全 `null`
  - E2E `isVisible()` 扫描：两份 `rc38-*.spec.ts` 仅保留 `acceptCookieIfVisible` 通用关闭弹窗辅助函数（第 286 行），其余核心断言全部改为 `expect(...).toBeVisible({ timeout: 10_000 })`
- **待 Wave C 独立复核填入项**：
  - [x] 脱敏截图复核（`/reset-password`、`/verify-email` 无明文令牌；`artifacts/rc3-final/22-auth-reset-password.png` 与 `artifacts/rc3-polished/22-auth-reset-password.png` SHA-256 一致 `1A9BD006C016ABE9C421F150D5CEB74CBF75FF54DFFB00B69F8859D616B325B7`）
  - [x] 移动端（320px/390px）代码块复制按钮不遮挡正文实测（`.of-code-block` 独立顶部工具栏，`getBoundingClientRect().bottom <= pre.getBoundingClientRect().top + 1` 全过，`36b-mobile-320-topic.png` 亲眼核验）
  - [x] Alpine 正式 `web` 镜像内 `/api/og/topic/[id]` 中文标题渲染实测（`font-droid-nonlatin` 4.3M，`OpenForum` `8bad0fbe...` vs `山野同行` `1abcc438...` 均非静态回退 `f8118a11...`，且底部 `<span>` 左右 `space-between` 对齐修复后复核 `5b6f00e4...`）
  - [x] 社区与跨引擎真浏览器闭环实测（`rc312-community-full-verification.spec.ts` Chromium **1/1 passed**；`01/02/03` 三引擎 **27/27**；`rc2-user-journeys` Chromium **16/16**；`rc38-cross-engine-auth` Firefox **1/1 passed**；WebKit 核心业务通过、末步说明见 `docs/RC3.12-COMMUNITY-VERIFICATION.md` §5 #3）
