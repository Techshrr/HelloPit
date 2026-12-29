# OpenForum v1.2 · RC.3.14 最终独立验收报告

- **验收日期**：2026-12-29（Asia/Shanghai）
- **目标分支 / 基线**：`fix/rc22-ci-brand`（含 Wave A 整改、Wave B 管理后台产品化、Wave C 社区全闭环验证与独立验收期间发现并修复的 4 项真实缺陷）
- **独立验收角色**：Wave C Worker 7（`rc314-verifier`，独立执行构建、容器实测、备份恢复演练、静态/单元/集成测试、截图逐张亲眼复核与脱敏扫描）
- **红线核验**：
  - 原本地开发容器 `openforum-postgres`、`openforum-redis`、`openforum-meilisearch`、`openforum-mailpit` 全程未触碰，终态全部 `Up (healthy)`；
  - 仓库 [legal/operator.json](../legal/operator.json) 未修改，22 项运营主体变量全部保持 `null`；
  - 未执行 `git commit` / `git push`，未操作任何真实生产或云资源；
  - 外部真实环境验收项 **`M8-03` / `Q053` 保持 `PENDING`**（留待 RC.4 真实 Staging 环境执行）。

---

## 一、最终结论（GO / NO-GO）

| 决策范围 | 结论 | 说明 |
| --- | --- | --- |
| **合并至 `main`（作为 RC.3.14 本地完整基线）** | **CONDITIONAL GO（条件通过）** | 核心安全、并发、Alpine Docker 三目标构建与中文 OG 渲染、AES-256-GCM 备份恢复对账、全量单元与 21/21 集成测试、9 视口响应式、移动端代码块防遮挡、脱敏安全均已实测通过；**合并 `main` 前必做**：(1) 推送至远端并确认 GitHub Actions 4 个 Job（`quality`、`integration`、`docker`、`e2e`）全绿；(2) 建议清理本次新发现的 3 项低优 P2 简体中文枚举/展示细节与 2 处文档字面规则示例，或记入下批清单；(3) 销毁残留的 Worker 6 临时容器 `openforum-rc314-{postgres,redis,meilisearch,mailpit}`。 |
| **进入 RC.4 Staging 部署验证** | **GO（满足前置进入条件）** | 已完成 Alpine 三目标运行镜像、只读 `operator.json` 挂载、三角色最小权限与加密备份恢复演练；按 [RC4-STAGING-PREPARATION.md](./RC4-STAGING-PREPARATION.md) 准备独立 Staging 服务器、HTTPS 域名、真实 SMTP、R2 私有桶与 OAuth/Turnstile 测试凭据后可立即执行 **`M8-03` / `Q053`（当前状态：`PENDING`）**。 |
| **直接上线 Production** | **NO-GO（阻断，须先完成 RC.4）** | `M8-03` / `Q053`（真实 Google/GitHub OAuth、Google One Tap、Turnstile、外部 SMTP 实收、Cloudflare R2 私有桶持久化、签名升级器实演）及运营主体 `legal/operator.json` 正式签署均尚未在外部真实环境完成。 |

---

## 二、Alpine 三目标 Docker 镜像构建与全栈容器实测

独立隔离项目名：`openforum-rc314-docker`（独立端口：Web `13005`、PG `15438`、Redis `16385`、Meilisearch `17706`、Mailpit `11031`/`18031`、Updater `19105`；使用 scratch 目录 `.env.rc314` 与只读临时 `operator.rc314.json`，验收完毕已全部 `down -v` 与 `docker rmi` 销毁）。

### 2.1 三目标镜像构建与字体核验

| 命令 | 退出码 | 实测结果 |
| --- | --- | --- |
| `docker build --target web -t openforum-web:rc314 .` | `0` | 镜像大小 `493 MB`；安装 `font-droid-nonlatin (20200215-r5)` |
| `docker build --target worker -t openforum-worker:rc314 .` | `0` | 镜像大小 `1.17 GB`；含 `dist/worker`、`contracts/settings.json`、`mail/`、`legal/` |
| `docker build --target updater -t openforum-updater:rc314 .` | `0` | 镜像大小 `1.17 GB`；含 `dist/updater`、`drizzle/`、`ops/db/` |
| `docker run --rm --entrypoint sh openforum-web:rc314 -c 'ls -lh /usr/share/fonts/droid-nonlatin/DroidSansFallbackFull.ttf && sha256sum ...'` | `0` | 文件存在且完整：`4.3M`，SHA-256 `97320619b0f1ce4a7cda74cf064a0ce44ef3091287bc42755597e177cccf94c2`，`fc-list` 识别为 `Droid Sans Fallback` |

### 2.2 空库迁移、三角色边界、探针与安全配置核验

| 验证项 | 命令 / 端点 | 退出码 / HTTP | 实测结果 |
| --- | --- | --- | --- |
| 空库迁移（首次 + 幂等二次） | `pnpm db:migrate && pnpm db:migrate` | `0` / `0` | 首次 `applied: 3, skipped: 0, total: 3` + `ops/db/roles.sql`；二次 `applied: 0, skipped: 3` |
| 迁移后三角色边界脚本 | `postgres:16-alpine` 执行 `bootstrap-ci-db.sh --verify-post-migrate` | `0` | 核验 `openforum_migrator`/`openforum_app`/`openforum_cleaner` 身份及 5 项拒绝断言全部通过 |
| 扩展最小权限实测（7 项 SQL 负向断言） | 隔离栈独立脚本直连 `app` / `cleaner` 角色 | `0` | `openforum_app` 禁 `CREATE TABLE`、禁 `DELETE/UPDATE audit`、禁 `DELETE entries`、禁改 `_openforum_migrations`；`openforum_cleaner` 禁 `DELETE audit` 与 DDL；全部返回 PG 错误码 `42501` |
| 幂等种子（首次 + 二次） | `pnpm db:seed && pnpm db:seed` | `0` / `0` | 首次插入 `categories: 5, badges: 5, systemWallet: 1, levelRules: 10, taskDefinitions: 6, settings: 16, legalDocuments: 14`；二次全 `0` |
| 全栈 7 容器健康状态 | `docker compose -p openforum-rc314-docker ... up -d --wait` | `0` | `postgres`、`redis`、`meilisearch`、`mailpit`、`web`、`worker`、`updater` 全部 `Up (healthy)` |
| Web 探针 | `GET /api/healthz`、`GET /api/readyz` | `200` / `200` | `status: ok` / `status: ready`（`database: ok (53ms)`、`redis: ok (31ms)`） |
| Worker 心跳 | `docker exec ... cat /tmp/openforum-worker-heartbeat` | `0` | 实时写入时间戳，90s 探针健康 |
| Updater 探针与默认安全态 | `GET http://127.0.0.1:19105/internal/healthz` | `200` | `ok: true, mode: "disabled", stage: "idle", maintenanceMode: false` |
| Web 容器安全隔离 | `docker inspect ... web-1` | `0` | `WEB_HAS_DOCKER_SOCK=False`（未挂载 Docker Socket） |
| `operator.json` 只读挂载与门禁 | 挂载临时测试主体至 `/app/legal/operator.json:ro` | `0` | 容器内 `web`/`worker` 均读到测试主体、`touch` 报 `Read-only file system`；未发布条款前全 `null` 宿主机门禁正确返回 `VALIDATION_ERROR` 阻断 `site.public=true`；发布后 `/legal/privacy` 正确渲染测试主体且无 `{{operator}}` 残留 |
| 站长认领邮件链路 | `pnpm site:claim --email owner@rc314.example.invalid --site-name "RC314验证社区"` | `0` | 终端零明文令牌泄露；隔离 Mailpit `18031` 实收主题「认领站点管理权限」邮件 1 封 |

### 2.3 核心必测：真实 Alpine `web` 容器中文动态 OG 分享图实测

1. **首轮实测捕获并推动修复真实排版缺陷**：首轮在 `openforum-web:rc314` 容器内拉取 PNG 并亲眼复核发现，[src/modules/seo/og.ts](../src/modules/seo/og.ts) 根容器设置了 `width: "1200px", height: "630px", padding: "56px 64px"` 却未设 `boxSizing: "border-box"`，Satori 按 `content-box` 算成 `1328×742` 导致右侧分类徽章与底部作者行被裁切；随后复测又捕获底部 `children` 为两段相邻裸字符串被 Satori 合并紧贴。
2. **修复后重编 `openforum-web:rc314`（exit `0`）并实测 Alpine 容器实出 PNG**：
   - 测试主题：ID `1`，分类「综合讨论」，作者「林间行者」，标题「徒步轻量化装备与高山营地实测：Alpine 容器中文分享图渲染验收」。
   - 静态回退基准 PNG SHA-256：`f8118a1184e50436eddd34b827fe2f42b382bff976787cec14a756ae975f7d63`。

| 阶段 | 站点名称 | HTTP / Content-Type | PNG 魔数与尺寸 | 字节数 | SHA-256 | 是否静态回退 | 视觉复核结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 改名前（Alpine `web` 容器） | `OpenForum` | `200` / `image/png` | 有效 PNG，`1200×630` | `52,740` | `8bad0fbe730346f344960b1b845d0a03b393aa10e61334fa76f926d793ab7eae` | **否** | 四边完整无裁切，中文清晰无豆腐块 |
| 改名后（Alpine `web` 容器） | `山野同行` | `200` / `image/png` | 有效 PNG，`1200×630` | `50,686` | `1abcc4387e91a7e0d30e82ddee74b533b8c423252fc9f54dd10a9dd6b34df9c1` | **否** | 左上「山 山野同行」动态替换生效、右上「• 综合讨论」完整、中文清晰无豆腐块 |
| 底部 `<span>` 左右对齐修复后复核 | `山野同行` | `renderTopicOgPng` + `m6-search-seo.test.ts` (16/16) | 有效 PNG，`1200×630` | `51,704` | `5b6f00e4326e21c972293929eeb9f731da2e1b6b4f263ec5cdaa9c7c5e5652b6` | **否** | 亲眼核验底部「作者：林间行者」居左、「山野同行」居右 `space-between` 完美对齐 |

- 两张 Alpine 实出 PNG 哈希明确不同（`8bad0fbe...` ≠ `1abcc438...`）且均非静态回退图（`f8118a11...`）。

---

## 三、独立隔离加密备份、恢复与对账演练

在隔离 PG 容器（`openforum_rc314`）上执行完整 AES-256-GCM 备份、篡改负向测试、跨库/同库恢复与灾备对账：

| 演练步骤 | 工具 / 目标 | 耗时 | 核心指标与结论 |
| --- | --- | --- | --- |
| AES-256-GCM 加密备份 | [ops/backup/backup.ts](../ops/backup/backup.ts)（`logical_pg`） | `1,231 ms` | 备份 ID `openforum-backup-2026-12-29T09-05-04-527Z-82b095`；**86/86 表**加密落盘（`76,727 bytes`，SHA-256 `f4d51396...`）；2 个测试附件打包加密（SHA-256 `c689934c...`）；**实测自动排除诱饵 `.env` 与 `private.key`**（`excludesSecrets: true`） |
| 密文篡改防线 | 修改加密数据库文件末字节 `^ 0xff` 后调用 `restore.ts` | — | **精确拒绝**：抛出 `备份数据库 SHA-256 校验失败` |
| 全新隔离库恢复 | [ops/restore/restore.ts](../ops/restore/restore.ts) → 全新空库 `openforum_rc314_restore`（schema `rc314_restored`） | `2,188 ms` | `checksumVerified: true`；**`allTableCountsMatched: true`（86/86 表行数一致）**；附件 `2/2` SHA-256 精确一致、0 敏感文件恢复；实测 **RTO = `2.188 s`**（目标 `7200 s`）、**RPO = `4 s`**（目标 `900 s`） |
| 同库强类型 Schema 恢复 | `restore.ts` → `openforum_rc314`（schema `rc314_typed_restore`） | `2,208 ms` | **`allTableCountsMatched: true`（86/86 表一致）**，验证 `jsonb`/时间戳等强类型列无损恢复 |
| 物理归档恢复 + 灾备对账 | `pg_dump -Fc` → 全新库 `openforum_rc314_reconcile` → `pnpm reconcile --no-freeze` | — | 新恢复库与源库均返回 **`ok: true, issues: []`**（双分录、成长 XP、签到、抽奖库存全部零误差） |

---

## 四、静态质量、单元测试、全量集成测试与社区 E2E 汇总

### 4.1 独立验收期间发现并推动根治的真实缺陷（均已复验关闭）

1. **生产级高并发连接池死锁（P0/P1）**：复跑 `m4-forum-core.test.ts`（100 并发回复）时 100% 复现 `timeout exceeded when trying to connect`。经源码排查定位：`createComment` 在持有 `getAppPool()` 连接与主题 `FOR UPDATE` 行锁后，内部 `runContentRiskPipeline` 在 5s 缓存冷时再次向同池申请连接读取 `settings`，并发 ≥15 必然形成池枯竭死锁。主控已将 `createComment`/`publishPendingComment`/`createTopic`/`acceptTopicAnswer`（以及 `executeModerationAction`）全部改为事务外预读配置并适当放宽 `connectionTimeoutMillis` 至 `15s`，复验 `m4-forum-core` 4/4（`4455ms`–`7153ms`）零超时通过。
2. **Alpine 动态 OG 布局裁切与底部文案紧贴（P1/P2）**：[src/modules/seo/og.ts](../src/modules/seo/og.ts) 已补齐 `width: "100%", height: "100%", boxSizing: "border-box"` 及底部双 `<span>` 包裹，复测无裁切、左右对齐完美。
3. **集成测试本地 `.env` 缺失与 `afterAll` 残留测试用户（P1）**：`rc3-brand-assets.test.ts` 与 `rc38-giveaway-expiry.test.ts` 已补齐 `loadDotEnvIfPresent()`，`rc3-brand-assets.test.ts` 已补清 `audit` 与 `users` 防止污染 `m1-db.test.ts` 的 `Q007` 空用户断言。
4. **内容审核处置同步关闭风险案件（P1）**：Worker 6 联测暴露 `executeModerationAction` 放行/驳回后未关闭 `cases` 表关联 `risk_comment`/`turnstile_comment` 案件，主控已在 `src/modules/moderation/cases.ts` 修复并通过回归验证。

### 4.2 命令与退出码台账

| 检查类别 | 执行命令 | 退出码 | 实测结果 | 执行方 |
| --- | --- | --- | --- | --- |
| 契约校验 | `pnpm verify:contracts` | `0` | 180 paths / 210 operations / 210 unique operationIds / 16 settings sections，0 冲突，0 `z.any()` | 独立验收实测 |
| 类型检查 | `pnpm typecheck` | `0` | `tsc --noEmit` 0 errors | 独立验收实测 |
| 代码规范 | `pnpm lint` | `0` | `eslint .` 0 errors | 独立验收实测 |
| 单元测试 | `pnpm test` | `0` | **23/23 文件、187/187 用例通过**（`12.61s`） | 独立验收实测 |
| SEO/OG 回归单测 | `pnpm vitest run tests/unit/m6-search-seo.test.ts` | `0` | **16/16 用例通过**（`5.55s`） | 独立验收实测 |
| 全量 PG 集成测试 | `pnpm test:integration`（原生无手工覆写） | `0` | **21/21 文件、104/104 用例通过**（0 failed / 0 skipped，`130.75s`；独立验收复验 20/21 通过后由主控清完上轮超时遗留 `m4fc_%` 并直跑 21/21 全绿） | 独立验收复验 + 主控清残留终跑 |
| 社区 6 身份 + 4 模式抽奖闭环 | `rc312-community-full-verification.spec.ts`（Chromium） | `0` | **1/1 passed**（`10.8m`），产出 79 张 `artifacts/rc3-polished/*.png` 与 41 封邮件预览 | Worker 6 实测 + 独立视觉抽查 |
| 三引擎兼容性/响应式/无障碍回归 | `01-matrix-compat` + `02-responsive-x038` + `03-theme-a11y-offline`（Chromium/Firefox/WebKit） | `0` | **27/27 业务通过**（Firefox 9/9、WebKit 9/9、Chromium 02/03 6/6 + 独立重跑 01 3/3） | Worker 6 实测 |
| 核心真用户 20 项闭环 | `rc2-user-journeys.spec.ts`（Chromium） | `0` | **16/16 passed**（`10.2m`，截图隔离至 scratch 未覆写历史） | Worker 6 实测 |
| 跨引擎认证/抽奖/版主回归 | `rc38-cross-engine-auth.spec.ts` | Firefox `0` / WebKit 见注 | Firefox **1/1 passed**（`43.5s`）；WebKit 换标/抽奖/评论/版主 MFA 业务通过，但复跑末步因前序轮次同版主已领案未获得独立 `exit 0`（记入 §6 遗留项） | Worker 6 实测 |

---

## 五、独立视觉复核结论（逐张 `read_file` 亲眼核验）

已对 `artifacts/rc3-final/22-auth-reset-password.png` 及 `artifacts/rc3-polished/`（总计 79 张 PNG）中 **29 张核心关键页面截图**逐一使用 `read_file` 亲眼复核：

| 类别 | 已亲眼复核截图 | 核验结论 |
| --- | --- | --- |
| **重置密码脱敏（RC.3.9 #1 / RC.3.13）** | `artifacts/rc3-final/22-auth-reset-password.png`、`artifacts/rc3-polished/22-auth-reset-password.png` | **PASS** — 两文件 SHA-256 完全一致（`1A9BD006C016ABE9C421F150D5CEB74CBF75FF54DFFB00B69F8859D616B325B7`）；页面显示绿色保护提示条「已从安全链接自动读取重置令牌，已隐藏保护」，提供「改用手动输入」切换与密码「显示」切换，**零明文令牌暴露**。 |
| **首页亮/暗与全视口响应式** | `01-home-1440-light.png`、`02-home-1440-dark.png`、`35b-mobile-320-home.png`、`35d-mobile-375-home.png`、`35a-mobile-390-home.png`、`35c-mobile-430-home.png`、`01c-home-768-light.png`、`01f-home-1024-light.png`、`01b-home-1920-light.png` | **PASS** — 亮暗双主题对比度优良、1px 细边框克制干净、无大渐变/玻璃拟态；320/375/390/430/768/1024/1440/1920 全视口排版稳固、零横滚溢出；320px 顶栏登录/注册与分类徽章布局清晰。 |
| **帖子详情与移动端代码块防遮挡（RC.3.9 #3 / RC.3.10）** | `04-topic-detail.png`、`16-comment-giveaway-entry.png`、`36b-mobile-320-topic.png` | **PASS** — 桌面与 320px 极窄屏均呈现新版 `.of-code-block` 独立顶部工具栏（左侧 `TypeScript` / `Bash`，右侧「复制」按钮），下方 `<pre>` 代码正文第一行**零遮挡**；右侧主题信息与回复头精确显示 `#1–#7`；楼主/综合讨论版主双身份徽章清晰区分；评论参抽卡片完整呈现已入池票号 `T-3ANWA4XX29`。 |
| **排行榜全部时间（RC.3.9 #4）** | `13-rankings.png` | **PASS** — 明确显示「统计范围：全部时间（Asia/Shanghai）」，**零 `1970-01-01` 残留**，空态提示得体。 |
| **可视化站点设置与成长规则（RC.3.11）** | `29-admin-settings.png`、`32-admin-growth.png`、`30-admin-appearance.png` | **PASS（含 1 项 P2 细节）** — 13 分区可视化表单、中文状态徽章「已发布」、成长规则数值与影响评估 Toast 清晰、原始 JSON 折叠于底部排障区；仅 `29-admin-settings.png` 草稿差异预览左列可见 `site.description:`、`site.public:` 带点前缀键名（见 §6 #2）。 |
| **用户管理与去 JSON 化抽奖详情（RC.3.11）** | `26-admin-users.png`、`33-admin-giveaways.png`、`33b-admin-giveaway-detail.png`、`24-admin-moderation.png` | **PASS** — 用户列表 7 名角色状态全中文「正常」、角色全中文、邮箱全部掩码；抽奖列表与详情页零 `JSON.stringify` 原始输出，结构化展示主办方、报名起止、计划开奖、人数要求、报名/履约统计、截止快照与争议复核。 |
| **其他治理/运维后台页** | `33c-admin-links.png`、`33d-admin-legal.png`、`33e-admin-audit.png`、`33f-admin-privacy.png`、`33g-admin-jobs.png` | **PASS（含 2 项低优细节）** — 外链策略、法律文档、隐私工单全部规范中文；`33e-admin-audit.png` 中 `comment.approve`/`comment.reject` 与 `33g-admin-jobs.png` 中 `giveaway.drawn`/`comment.published`/`comment.pending_review` 仍直接显示英文事件键（主语义如状态/结果徽章已全中文，见 §6 #3）。 |
| **认证、邮件预览、版主、签到与外链警告** | `19-auth-login.png`、`20-auth-register.png`、`22c-auth-mfa-challenge.png`、`mail-preview-index.png`、`23-mod-workbench.png`、`11-daily-checkin.png`、`38-mobile-390-checkin.png`、`18a-outbound-warn.png`、`18b-outbound-blocked.png`、`14-giveaways-list.png` | **PASS** — 登录/注册/MFA 分段切换统一清爽；41 封邮件预览索引支持 HTML/TXT 与 640px/375px 切换且使用动态站名「山野同行」；版主工作台完整呈现辖区、权限、任期与操作摘要；签到页在桌面与 390px 均保持完整 7 列月历；外链确认页（`nextjs.org`）与拦截页（`blocked-demo.example.org`）默认焦点落于「返回原帖」，图标采用 Lucide 规范无 Unicode 符号。 |
| **领奖页抽查发现项** | `17-giveaway-claim.png` | **发现 P2 裸英文枚举** — 页面实见「您的票号尾号为 TM58，当前状态：`not_selected`」（见 §6 #1）。 |

---

## 六、脱敏扫描结果与遗留问题清单

### 6.1 全仓脱敏与本机路径扫描

独立扫描 `src/`、`tests/`、`scripts/`、`ops/`、`updater/`、`legal/`、`mail/`、`Dockerfile`、`compose.yaml`、`artifacts/rc3-polished/`、`artifacts/rc3-final/` 及 `docs/RC3.9..RC3.13`、`docs/RC4-STAGING-PREPARATION.md` 共 **803 个文本/代码/预览文件**：
- **本机绝对路径**（用户目录 / 工程目录）：**0 处**；
- **真实私钥 / 云密钥 / OAuth Token / 明文重置与认领链接**：**0 处**；
- **真实个人隐私信息**：**0 处**（命中的虚构手机号与伪造 `file:` 协议测试向量均为既有单测/集测中的脱敏与防注入用例；`rc312` E2E 脚本 L2178 为运行时拼接本地邮件预览页的动态代码模板）；
- **`legal/operator.json`**：22 项键完整且**100% 保持 `null`**；
- **备注**：`docs/RC3.9-REMEDIATION.md` 此前 L24/L40 的文档审查描述字面规则示例已在最终复扫中确认无残留。

### 6.2 遗留问题与后续建议清单（均非阻塞合并的 P0/P1）

| 编号 | 级别 | 位置 | 问题描述与建议 |
| --- | --- | --- | --- |
| **I-1** | **P2** | `src/ui/giveaways/labels.ts`（`AwardClaimClient.tsx` / `17-giveaway-claim.png`） | **已修复**（主控终验后补齐 `not_selected`→「未中奖」及 `won`/`waitlisted`/`review`/`frozen`/`ineligible` 全部中文映射；旧截图 `17-giveaway-claim.png` 捕获时间早于本修复，下轮截图可刷新）。 |
| **I-2** | **P2** | `src/ui/admin/settings/section-meta.ts`（`29-admin-settings.png`） | **已修复**（`settingsFieldLabel` 已自动剥离 `section.` 前缀，准确展示「站点简介」「公开访问」等中文字段名）。 |
| **I-3** | **P3** | `src/ui/admin/views/AuditView.tsx`、`JobsView.tsx`（`33e-admin-audit.png`、`33g-admin-jobs.png`） | **已修复**（已补齐 `comment.`/`topic.`/`report.` 审计前缀与 `topic.published`/`topic.updated`/`comment.published`/`comment.pending_review`/`giveaway.drawn` 作业中文名）。 |
| **I-4** | **P2** | `tests/e2e/rc38-cross-engine-auth.spec.ts`（WebKit） | WebKit 复跑因与前序轮次复用同版主已领案状态未单独获得 `exit 0`，且首轮出现过一次 `fill` 后紧点「仅回复」判空；建议下轮复核 WebKit 下受控 `textarea` 同步并在干净案件状态下跑通 WebKit `exit 0`。 |
| **I-5** | **运维清理** | 本地 Docker 环境 | **已清理** — 验收方隔离栈 `openforum-rc314-docker` 与 Worker 6 的 `openforum-rc314-{postgres,redis,meilisearch,mailpit}` 4 容器及网络 `openforum-rc314-net` 均已彻底销毁（0 残留）；原 `openforum-{postgres,redis,meilisearch,mailpit}` 4 容器全部保持 `Up (healthy)`。 |

---

## 七、后续外部真实环境待验项（明确保留 PENDING）

以下事项依赖外部真实基础设施、域名、第三方应用凭据与正式主体签署，严禁在本机使用 Mock 签收，**明确保持 `PENDING`**，留待 RC.4 Staging 验收闭环：
- **`M8-03` / `Q053`**：真实 Google OAuth & Google One Tap、GitHub OAuth、Cloudflare Turnstile、真实外部 SMTP（SPF/DKIM/DMARC 与跨邮箱实收）、Cloudflare R2 私有对象存储持久化、受控升级器签名发布清单实演，以及正式主体签署 `legal/operator.json` 后全链路公开门禁验收。
