# RC.2 / RC.2.1 发布就绪度评估（Staging Go / No-Go）

- **初评日期**：2026-12-28（RC.2 @ `8f69823` → NO-GO，发现 `RC2-F001..F008`）
- **复评日期**：2026-12-29（RC.2.1 @ `b761153`）
- **最终结论**：**GO FOR STAGING（具备进入 Staging 条件 · 全部本地可验证 P0/P1/P2 缺陷与运维优化已闭环并通过干净 Linux Docker 栈复测；真实第三方凭据、HTTPS 域名与运营主体签署单独保留待 Staging 联调）**

---

## 一、已闭环验证矩阵

1. **RC.1 独立审计 26 条缺陷（11 P0 / 11 P1 / 4 P2）**：已在 commit `8f69823` 全部闭环并经全量回归（`verify:contracts` 180 paths/210 ops、`typecheck`/`lint` 0/0、Worker/Updater ESM 构建、22 单元 / 184 用例、18 集成 / 100 用例）通过。
2. **RC.2 / RC.2.1 全新隔离 Docker 实测发现的 9 项业务缺陷 + 6 项运维优化**：
   - `RC2-F001` [P0]：沙盒待审主题/评论审核放行回填 `outbound_links` 与 `/jump/{ref}`（commit `0ee267c`，集成 + E2E Test 16 实测）
   - `RC2-F003` [P1]：法律公开校验改用 `APP_ENV === "production"`（commit `0ee267c`，E2E Test 01 实测）
   - `RC2-F004` [P1]：首次发布必选条款强制 `mandatory=true` + 注册查询兼容（commit `0ee267c`，单测 + E2E Test 01/02 实测）
   - `RC2-F005` [P1]：并发 `GET /api/auth/context` 合法 CSRF Cookie 复用 + `CookieConsentBanner` 单例（commit `0ee267c`，集成 + E2E Test 05/17/18/19 零规避实测）
   - `RC2-F008` [P1]：沙盒首帖审核放行补发标签计数/`topic.published`/`content.matured`/`first_topic` 任务（commit `0ee267c`，集成 + E2E Test 09 实测领取）
   - `RC2-F009` [P1]：非正文元数据递增 `version` 时，若当前正文仍引用 `/jump/{ref}` 则保持外链有效（commit `b761153`，集成 + `m6-privacy-outbound` + E2E Test 16 实测）
   - `RC2-F006` / `RC2-F007` [P2]：Cookie 横幅全宽贴底；点赞/反对按钮动态 `aria-label`（commit `0ee267c`）
   - `RC2-OPS-01..06` [P2]：RFC5322 显示名解析、自定义 `MAILPIT_SMTP_PORT`、Worker 镜像内置 `reconcile.js` 与 `contracts/settings.json`、`prod-deps` 瘦身（`1.47GB` → **`1.17GB`**）、`worker` 容器心跳 `healthcheck`（7/7 `healthy`）、消除 `pg` 并发 `client.query` 弃用告警（实测 **`0`** 条）
3. **全新隔离 Linux Docker 全栈实证**：
   - `pnpm install --frozen-lockfile`、3 目标镜像构建、7/7 容器 `Up (healthy)`、Web 无 `docker.sock`、弱密钥 fail-closed、空库迁移 + 双次幂等 Seed、宿主机带显示名 `site:claim` 直投 Mailpit、容器内业务态 `reconcile.js` 零差错。
   - **灾备恢复实测（RC.2）**：AES-256-GCM 加密备份 → 隔离 `rc2_restored` 恢复 **86/86 表一致 + 5/5 附件 SHA-256 一致**（RPO `36s` / RTO `1.941s`）、防覆盖主库护栏与快照早于外部发奖自动冻结（`SNAPSHOT_OLDER_THAN_EXTERNAL_ISSUE`）生效。
4. **20 项真用户 Playwright E2E 闭环（零 Cookie 注入）**：
   - **Chromium 16/16 块（全部 20 项）一次串联全绿**（10.0m），**Firefox / WebKit 移动端 390px/320px 2/2 全绿**（20.1s），Mailpit 实收 **17 封**真实业务邮件。

---

## 二、进入 Staging 后待执行的外部联调与观察项（非本地阻断）

### 外部凭据与合规（`PENDING_REAL_CREDENTIALS` / `PENDING_OPERATOR_SIGN_OFF`，见 `qa/provider-matrix.csv`）
- 真实域名 HTTPS 反向代理与 `APP_URL` / `__Host-` 会话 Cookie 校验
- 真实运营主体填充 `legal/operator.json` 并由运营方确认发布必选条款
- Google OAuth、GitHub OAuth、Google One Tap、Cloudflare Turnstile、生产 SMTP（465/587 + `SMTP_ALLOWED_HOSTS`）、S3 / Cloudflare R2 私有桶、授权外部镜像仓库实测

### 后续非阻断优化观察项
- **匿名态/窄屏自定义小 Logo 观察**：`rc2-11`/`rc2-13` 中自定义 `brand.logoId`（16×16 测试 PNG）偶现回退 `alt`/占位图标，建议在 Staging 复核匿名态 `/api/uploads/[id]` 鉴权与缓存策略。
- **真实定时开奖/递补**：RC.2.1 E2E 已实测双管理员独立审核、站长自审回避、点击报名、口令评论参抽与幂等单票；真实到期自动开奖/通知/领奖/过期递补已在 `tests/integration/rc1-worker-e2e.test.ts` 通过真实 Worker 进程验证，可在 Staging 配置真实定时窗口做一次线上演练。
- **CI 远端实跑**：`.github/workflows/ci.yml` 已拆分为 `quality`/`integration`/`docker`/`e2e` 4 Job，待用户授权合并/推送后确认远端 Actions 实跑结果。
- **生产前审批**：当前所有改动均在本地分支 `fix/rc1-integration`（`main` 仍为原始交付基线 `d6b15746c0d38bec636dc7ee09631588b2e53417`），未合并 `main`、未推送远端、未部署生产。

---

## 三、隔离环境清理核验

- RC.2（`openforum_rc2_clean` / `_rc2_clean_verify`）与 RC.2.1（`openforum_rc2_1` / `_rc2_1_clean_verify`）容器、卷、网络、测试镜像均已彻底清除，临时目录已移入 Windows 回收站。
- 原开发目录 `openforum-postgres`、`openforum-redis`、`openforum-meilisearch`、`openforum-mailpit` 及其原有命名卷均完好健康运行。
