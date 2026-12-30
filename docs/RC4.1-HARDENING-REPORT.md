# OpenForum v1.2 RC.4.1 · 独立复审整改、备份恢复与真机验收报告（脱敏）

- **修复分支**：`fix/rc41-hardening`（基于 `main` 基线 `c5cc0a95bd03e72d65fde92b778f54832868684b`；暂未合并 `main`、未发 Release、未开放公众注册）
- **服务器运行代码 SHA**：`1134218ce9641b1da1f1ce3817511c21bfa15ebe`（`/opt/hellopit-docker`，Compose project：`hellopit-staging`，公网测试域名：`https://www.hellopit.com`）
- **CI 基线验证**：GitHub Actions **#12**（`https://github.com/Techshrr/HelloPit/actions/runs/52751959266`，SHA `1134218ce9641b1da1f1ce3817511c21bfa15ebe`）**4/4 Job `completed / success`**（本报告与 `ops/runbooks/staging-backup.sh` 权限加固提交后对应的最新 CI 状态见最终交付汇报）
- **脱敏说明**：本报告不含任何服务器密码、SSH 私钥、站长密码、TOTP 种子、恢复码、数据库 DSN、加密密钥或本机绝对路径。

---

## 一、逐项整改清单（问题 → 根因 → 方案）

| 优先级 | 问题 | 根因 | 修复方案 |
| --- | --- | --- | --- |
| **P0** | 未发布法律文档向访客回退原始模板及 `{{operator}}` / `{{siteName}}` 等变量，前台含 `English` 切换与 `SHA-256` | `getPublicLegalDocument` 在无已发布中文记录时回退原始模板，发布前缺少占位符/日期/标题校验 | 移除公开模板回退，未发布展示中文「暂未发布」态；删除前台 `English` 切换与 `SHA-256`；新增 `validateLegalDocumentForPublish` 与 `GET /api/admin/legal?mode=template` 后台预览（自动注入站点名/简介/有效联系邮箱/域名，禁虚构主体） |
| **P0** | 注册可用性存在 fail-open 且 `staging`/`production` 下对普通访客承诺 Mailpit 邮件可达 | 注册页/接口未综合校验全部 3 份必选中文法律文档（`terms`/`privacy`/`guidelines`），且未区分真实 SMTP 与本地隔离 Mailpit | 新增 `src/modules/mail/delivery-status.ts`（区分 `real_smtp`/`local_mailpit`/`unconfigured`，`staging`/`production` 默认关闭自助承诺，保留 `ALLOW_MAILPIT_SELF_SERVICE=1` 与 `APP_ENV=test`/`development`）与 fail-closed `registration-availability.ts`，统一接入注册、邀请、OAuth/One Tap 新用户、`complete-signup` 与 `forgot-password` |
| **P0** | RC.4 报告将“新建备份立即恢复的 7 秒样本年龄”误表述为持续 RPO，且缺乏失败/过期告警、完整 7 项配置快照与最小权限隔离 | 备份脚本未拆分样本年龄/计划间隔/可保证 RPO/脚本耗时，未持久化 `status.json`；历史备份目录在 `/var/backups/openforum`，`web` 容器挂载点无法可见；快照子目录默认 `0755` | 拆分 `backupCreatedAt`/`backupAgeSeconds`/`scheduledBackupIntervalSeconds`/`walArchivingEnabled`/`guaranteedRpoSeconds`/`rpoGuaranteeStatus`/`restoreScriptDurationSeconds`/`fullServiceRecoveryNote`/`remoteOffsite`；本机路径禁冒充异机；新增 `ops/backup/check-backup-health.ts` 与 `ops/runbooks/staging-backup{,-healthcheck}.sh`（打包全部 7 项配置、每 6h 备份 + 每小时健康检查、高水位 `≥80%` 自动裁剪）；`BACKUP_DIR` 设为卷内 `_data`（`711 root:root`）、快照子目录与密文文件 `700`/`600`、`status.json` `644` 供只读 `web` 容器读取；后台概览实时展示备份健康卡 |
| **P1** | 前台/个人中心/后台多处列表写死 `page: 1`、`LIMIT 30` 或缺少分页控件 | 后端已具备分页能力但前端页面未接 URL `page` 参数与分页器 | 新增 `src/lib/pagination.ts`；补齐 `/giveaways`、`/me/giveaways` + `/api/account/giveaways`、`/ruling`、`/tasks`、`/giveaways/new`（消除 `LIMIT 30`）、`/settings/invites`、`/settings/privacy/confirm`、`/api/account/blocks`、`/following`、`/u/[username]`、`/bookmarks`、`/growth/history`、`/notifications`、`/me/posts`、`/rankings`、`/search` 以及 6 个后台/版主视图（`ModWorkbenchClient`、`TagsView`、`CategoriesView`、`BadgesView`、`AnnouncementsView`、`TasksView`） |
| **P1** | 功能开关与前台文案不一致 | 登录页在未启用 OAuth 时展示第三方引导；搜索页暴露「标签 slug」且未区分 `site_private`/故障/降级/无结果；抽奖未拆分双开关；配置更新后缓存未整站失效 | 登录页动态隐藏未启用 OAuth 文案；`/search` 显式区分四态并移除开发术语；拆分 `giveaways`/`memberGiveaways` 开关并保留历史及合法领奖权益；签到/补签/任务/排行榜开关联动并接入 `revalidatePath("/", "layout")` |
| **P1** | 缺乏安全无缝的正式站长交接流程 | 原仅支持先解绑或手动运维，缺少不破坏现凭据的 MFA 重绑与恢复码轮换入口 | 新增 `POST /api/auth/mfa/rotate`、`POST /api/auth/mfa/rotate/confirm`、`POST /api/auth/mfa/recovery-codes`（须 5 分钟近期认证，中途取消不影响现有 MFA）；`/settings/security` 新增 6 步「站长正式交接检查清单」 |
| **UI/UX** | 首页含开发说明、重复发布按钮与重复成长入口 | 空态未收敛，辅助栏存在重复链接 | 移除「新站点不预置任何模拟帖子」等开发说明；空态隐藏右栏重复「发布主题」主按钮；合并右栏成长/签到/榜单入口并接 `features` 开关；精修 `AuthShell`、徽章层级、暗色焦点环（`2px solid`）、`prefers-reduced-motion` 与 320px/390px 触控热区 |

---

## 二、核心修改范围与新增测试

- **业务与 UI 变更**：法律文档防泄漏与校验、统一注册可用性、MFA 无缝重绑与 6 步交接清单、`src/lib/pagination.ts` 与前后台分页、功能开关联动与 `revalidatePath`、UI/UX 精修、备份健康卡与 `ops/backup/` / `ops/restore/` / `ops/runbooks/`（详见分支 `fix/rc41-hardening` 提交历史）。
- **本轮收尾补强**：`ops/runbooks/staging-backup.sh` 补齐 `openforum-backup-*` 子目录 `chmod 700` 与快照文件 `chmod 600` 最小权限收紧，并同步至服务器 `/usr/local/sbin/openforum-staging-backup.sh`（`bash -n OK`）。
- **契约对齐**：`183 paths / 213 operations / 213 unique operationIds, 16 settings sections, 0 conflicts, 0 z.any()`.
- **新增自动化测试**：
  - `tests/unit/ops-backup-restore.test.ts`（6 用例）
  - `tests/unit/rc41-hardening.test.ts`（13 用例）
  - `tests/integration/rc41-hardening.test.ts`（4 用例）
  - `tests/e2e/rc41-hardening.spec.ts`（5 用例 × 3 引擎 = 15 用例，已纳入 `.github/workflows/ci.yml`）
- **修复测试夹具**：`tests/integration/m3-auth-core.test.ts`、`tests/integration/m3-oauth-account.test.ts` 补齐干净已发布中文 `terms`/`privacy`/`guidelines`；`tests/e2e/rc2-user-journeys.spec.ts` 改为调用 `mode=template` 填补变量后再发布。

---

## 三、全量测试与构建验证结果

| 验证项 | 命令/方式 | 结果 |
| --- | --- | --- |
| 契约检查 | `pnpm verify:contracts` | **PASS**（183 paths / 213 operations） |
| 类型检查 | `pnpm typecheck` | **PASS**（0 errors） |
| 静态检查 | `pnpm lint` | **PASS**（0 errors / 0 warnings） |
| 单元测试 | `pnpm test` | **PASS**（25/25 文件，206/206 用例） |
| 三目标构建 | `pnpm build` / `pnpm worker:build` / `pnpm updater:build` | **PASS** |
| 远端 CI #12（`1134218`） | `quality` / `integration` / `docker` / `e2e` | **4/4 `success`** |
| 公网三引擎 Playwright | `E2E_EXTERNAL_SERVER=1 E2E_BASE_URL=https://www.hellopit.com pnpm exec playwright test tests/e2e/rc41-hardening.spec.ts --project=chromium --project=firefox --project=webkit` | **PASS**（15/15，`1.0m`，exit 0） |
| 备份脚本语法检查 | `bash -n /usr/local/sbin/openforum-staging-backup{,-healthcheck}.sh` | **PASS**（exit 0） |

---

## 四、真实多类附件 + 7/7 配置快照加密备份与隔离恢复演练

- **模拟 Cron 环境**：`env -i` 传入与 `/etc/cron.d/openforum-staging-backup` 一致变量，执行总耗时 `4s`（`backup.ts` `970ms`），生成加密快照 `openforum-backup-2026-12-30T12-49-33-282Z-902f35`。
- **7/7 部署必需配置快照**：解密校验 `snapshot-manifest.json` → `expectedCount=7, includedCount=7, skippedCount=0, complete=true`（覆盖 `.env`、`compose.override.yml`、`legal/operator.json`、`Caddyfile`、`cron.d`、`logrotate.d`、`openforum-staging-backup.sh`）。
- **6 类真实测试附件（`rc41-drill/`）**：
  - `avatars/avatar-sample.png`（99 B）
  - `brand/logo-sample.png`（135 B）
  - `posts/post-sample.png`（158 B）
  - `posts/post-sample.jpg`（161 B）
  - `misc/small-meta.json`（222 B，`<1KB`）
  - `misc/large-blob.bin`（1,258,291 B，`>1MB`）
- **独立隔离恢复**（新建库 `openforum_rc41_restore_drill`，schema `restore_drill` + `/tmp/rc41-restore-uploads`，未触碰主库 `openforum`）：
  - `checksumVerified`: **`true`**
  - `tableCount`: **`86/86` 表行数完全一致**（`mismatchedTables: []`）
  - `attachmentChecks`: **`6/6` 验证通过**（`mismatchedFiles: []`）
  - 宿主机 `sha256sum` 逐文件比对（`diff -u`）：**100% MATCH**
- **精确 RPO / RTO 口径（修正原 RC.4 报告“RPO 7s”误用）**：
  - `backupCreatedAt`: `"2026-12-30T12:49:33.282Z"`
  - `backupAgeSeconds`: **`6`**（**仅代表样本新鲜度，绝非持续 RPO**）
  - `scheduledBackupIntervalSeconds`: **`21600`**（6 小时）
  - `walArchivingEnabled`: **`false`**
  - `guaranteedRpoSeconds`: **`21600`**（`rpoGuaranteeStatus: "exceeds_target_without_wal"`，超出 `900s` 目标）
  - `restoreScriptDurationSeconds`: **`2.051`**（**仅代表恢复脚本程序耗时**，不含停服、取离线密钥、重放删除墓碑、清会话/队列、对账、重建搜索索引与切流）
  - `remoteOffsite`: `{ "configured": false, "status": "pending_unconfigured", "targetLabel": null }`
- **最小权限隔离与健康检查告警演练**：
  - 演练产物清理后重跑干净备份 `openforum-backup-2026-12-30T12-49-41-788Z-bbc829`；
  - `web` 容器（uid 1001）实测可读取 `/data/backups/status.json`（脱敏状态）；`ls /data/backups`、`ls /data/backups/config-snapshots`、`ls /data/backups/openforum-backup-*` 均返回 `Permission denied`；
  - 真实健康检查返回 **`exit 0`**（`criticalCount=0, warningCount=0, infoCount=2`）；
  - 独立临时目录模拟过期/失败 `status.json` 返回 **`exit 2`**（`overallSeverity="critical"`, `criticalCount=2`, `BACKUP_LAST_RUN_FAILED` + `BACKUP_STALE`），临时目录已销毁；
  - 历史 `/var/backups/openforum` 备份（含变更前 `openforum-backup-2026-12-30T12-05-03-608Z-4b6545`）原样保留。

---

## 五、服务器部署前后资源占用对比

| 指标 | 部署前基线（`2026-12-30T12:04:57Z`，`80b86ca`） | 部署后核验（`2026-12-30T13:00:12Z`，`1134218`） |
| --- | --- | --- |
| 内存已用 / 总量（可用） | `1.3Gi / 7.7Gi`（`6.5Gi` 可用） | `1.3Gi / 7.7Gi`（`6.5Gi` 可用） |
| Swap 已用 / 总量 | `916Ki / 2.0Gi` | `1.3Mi / 2.0Gi` |
| 系统盘 `/`（剩余） | `11G / 30G`（`40%`，`17G` 可用） | `13G / 30G`（`45%`，`16G` 可用） |
| 容器健康状态 | 7/7 `healthy` | 7/7 运行（`web` 刚重启 `readyz=200` 过渡至 `healthy`） |
| 应用容器内存采样 | `web` `122Mi` / `worker` `56Mi` / `updater` `20Mi` | `web` `132.8Mi` / `worker` `63.87Mi` / `updater` `21.52Mi` |
| 公共健康探针 | `200` | `/api/healthz` `200`、`/api/readyz` `200`（PG `2ms`, Redis `7ms`） |

（注：系统盘增量 `+2G` 主要来自保留的 `rollback-80b86ca` 回滚镜像与 `openforum-tools:rc41`；误建的空 `hellopit-docker` 堆栈已精确清理且零引用。）

---

## 六、公网真机多视口、分页与双态截图验收

- **空状态（10 张）**：全部 `status=200 overflow=0 consoleErr=0 5xx=0 forbidden=[]`。
- **有内容态（12 张，临时 `941000000000`–`941999999999` 独立 ID 段中文数据）**：全部 `status=200 overflow=0 consoleErr=0 5xx=0 forbidden=[]`。
  - **分页核验**：首页（`70` 链接 / `2` 链接，`overlap=0`，`reloadMatched=true`，前进后退正常，非法/超页 `200`）；`/giveaways`（`24` / `4`，`overlap=0`，筛选 `mode=button` 与非法/超页 `200`）；`/ruling`（p1/p2 内容不同，超页 `200`）；`/rankings`（含「全部时间」、无 `1970-01-01`）。
  - **6 视口**：`320×568`、`390×844`、`768×1024`、`1024×768`、`1440×900`、`1920×1080` 全部 `overflow=0`。
  - **无障碍与主题**：Tab 焦点环 `solid 2px`；暗色背景由 `rgb(243, 245, 247)` 切换为 `rgb(16, 22, 29)`；等效 `720px` 宽度（200% 缩放）`overflow=0`。
- **站长后台（3 张）**：备份健康卡、法律 7 份草稿缺变量禁发与模板预览、6 步交接清单与 MFA 无缝重绑入口全部实测可见；站长态 `/api/search` 返回 `200`（`degraded: false`）；临时会话已吊销（`owner_sessions=0`）。
- **数据清理核验**：精准清理后 `users=1`（仅站长）、`topics=0`、`comments=0`、`giveaways=0`、`rulings=0`、`cases=0`、`growth_accounts=0`、`owner_sessions=0`；`settings.site.public=false`、`settings.features.giveaways=false`、`settings.features.memberGiveaways=false`。
- **截图目录**：`artifacts/rc41-staging/`（共 25 张 PNG + `README.md`）。

---

## 七、未验证 / PENDING 项与安全提示

- **外部真实服务（均保持关闭或 `PENDING`，未用模拟数据冒充）**：Google OAuth、Google One Tap、GitHub OAuth、Cloudflare Turnstile、正式外部 SMTP、Cloudflare R2 私有桶、授权外部镜像仓库（Updater `disabled`）、**异机加密备份目标**（`pending_unconfigured`）、**持续 WAL 归档**（当前无 WAL，无法宣称 15 分钟持续 RPO）。
- **合规与品牌资产**：`legal/operator.json` 保持 22 项全 `null` 原始模板；只读扫描本机 `Documents\LOGO` 全部 30 个子目录确认**无 HelloPit 正式源文件**，未重绘替代，保留后台 `/admin/appearance` 上传能力。
- **非阻断视觉优化项**：管理后台 `/admin` 「系统运行」4 列网格下第 5 张卡「异机备份与磁盘」单独折行占 1 格，可在后续 UI 迭代改为 3+2 或 5 列布局。
- **站长交接安全提示**：正式接管站长账号时，请按 `/settings/security`「站长正式交接检查清单」依次完成：近期认证 → 更换并验证正式站长邮箱（需先配正式 SMTP）→ 修改登录密码 → 无缝重绑个人 MFA 验证器 → **重新生成并离线保存 10 枚恢复码（作废测试期旧恢复码）** → 核查审计日志。

---

## 八、合并 `main` 与 RC.5 准入评估

- **是否满足合并 `main` 条件**：**建议待人工复核 `artifacts/rc41-staging/` 截图与本报告后执行快进合并**（当前代码已通过本地全量检查、CI #12 4/4 全绿、服务器真机升级及隔离恢复演练；按指令暂留 `fix/rc41-hardening` 等待确认，未合并 `main`）。
- **是否满足正式公开运营 / RC.5 上线条件**：**尚不满足公开运营**，须先补齐真实运营主体签署与发布必选法律条款、正式 SMTP 与外部第三方凭据、异机备份目标（及按需开启 WAL 归档实现 ≤15 分钟 RPO）、正式站长交接轮换凭据与 `HelloPit` 正式品牌源文件。
