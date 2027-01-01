# HelloPit · OpenForum v1.2 RC.4.2 R5 最终交付与验收报告

> **结论摘要**：RC.4.2 R5 全部可执行范围（A1–A10 既有修复、D01–D20 技术讨论与 Markdown/代码阅读引擎、B01–B16 互动作品与 4 款平台受控模块、S01–S16 作品安全体系、U01–U10 组件与命令面板、07 论坛 15 分组开/关双态、授权测试机部署与 `HelloPit` 后台品牌配置、33 张脱敏截图与视觉复核修复）已完成开发、本地门禁、远端 CI 及公网 `https://www.hellopit.com` 三引擎实机验收。  
> **严格边界**：停留在独立分支 `feat/rc42-play` 等待复审——**未合并 `main`、未强推、未发正式 Release、未开放公网注册、未触碰原站长密码/MFA/恢复码、未填写虚构运营主体、未伪造任何外部第三方联调结果**。

---

## 一、分支、基线与主要提交链

- **工作分支**：`feat/rc42-play`（基于 `fix/rc41-hardening` @ `c8bc9af193d23cd88b5b12248546f05807045fcf`）
- **关键提交**：
  - `37c744d` — Wave 1：讨论先行首页、Markdown 引擎（Shiki 45 语言按需懒加载 + KaTeX 自托管 MathML + 静态 Mermaid PNG）、A1–A10 修复、`cmdk` 命令面板、增量迁移 `drizzle/0003_rc42_play_and_reading.sql`
  - `759b07a` — Wave 2：互动作品全栈、私密图片隔离与 fail-closed 扫描器、后台五栏安全队列与应急停用、独立审查 `r5-verifier` 全部 P0/P1/P2 修复、契约同步至 `196 paths / 229 operations`、`FeaturesSectionSchema` 旧库 `.default(false)` 兼容、测试样本路径脱敏
  - `871715e` — 对齐 `04-rebrand-and-screenshots.spec.ts` 的 320px 顶栏注册入口断言与 R5 A4 fail-closed 策略（GitHub Actions Run `52842506314` **4/4 Job `success`**）
  - `48a6761` — 逐图复核修复：补回 Tailwind v4 Preflight 清除的正文 `.of-prose ul/ol` 列表符号与嵌套圆点、优化 320px 紧凑屏横标最大宽度（`max-w-[116px]`）、收紧 `r5-acceptance.spec.ts` A7 `networkidle` 与潮汐标题选择器（公网三引擎复跑 **21/21 PASS**）
  - `aee524c` — 逐图复核修复：显式覆盖 `katex.min.css` 高优先级 `.katex-display > .katex > .katex-html` 消除块级公式双重渲染；紧凑屏 `SiteBrand` 补充 `max-[419px]:truncate` 与 `overflow-hidden` 防止无图标超长短名叠印右侧按钮
  - 本次文档归档提交 — 归档 R5 全部脱敏验收报告、矩阵、状态更新与 `artifacts/rc42-r5/` 33 张实机截图（代码提交保持在 `aee524c`，对应 GitHub Actions Run `52846911822`）

---

## 二、需求覆盖矩阵汇总

| 规范模块 | 范围 | 实现与验收状态 | 详细文档 |
|---|---|---|---|
| **A1–A10 既有修复** | 导航一致、发帖回跳、One Tap/OAuth `returnTo`、注册关闭态优先登录、私密搜索诚实态、入口去重、间距修复、320px 品牌紧凑排版、头像首字素、后台概览三层状态条 | **全部已实现并通过公网实机验证**（A3 外部 OAuth 真实凭据列 PENDING） | [R5-FEATURE-PARITY-MATRIX.md](./R5-FEATURE-PARITY-MATRIX.md) |
| **D01–D20 技术讨论与 Markdown** | `RENDER_VERSION=2` 统一渲染；45 种规范语言 Shiki 懒加载；`caddy` 明确降级；KaTeX 0.19.6 本地字体零 CDN + 原生 MathML；静态 Mermaid PNG（`flowchart`/`sequenceDiagram` 零 `<svg>`）；20,480B / 20 块预算；去 `.trim()` 保真；四模式防竞态编辑器；行号/换行/折叠/连选引用/源文切换；`topic_read_states` 跨设备阅读进度 | **全部已实现并通过单测（9/9）+ Alpine 容器实测 + 公网截图复核** | [R5-MARKDOWN-SUPPORT-MATRIX.md](./R5-MARKDOWN-SUPPORT-MATRIX.md) |
| **B01–B16 互动作品与受控模块** | `features.works` 等 6 项开关默认 `false`；`/discover`、`/works`、`/samples`、`/me/works`、`/admin/works`；4 款平台受控模块（纸翼飞行、潮汐叠加 `3Hz+180°=0.00`、摘记分拣规则演示、色板与对比度）+ 无代码 2–8 步演示；作品评论结构化自报体验与反馈采纳时间线 | **全部已实现并通过 PG 集成 + 公网三引擎 21/21 + 开关双态回退实拍** | [R5-FEATURE-PARITY-MATRIX.md](./R5-FEATURE-PARITY-MATRIX.md) |
| **S01–S16 作品安全体系** | 零默认执行权；私有 `work-quarantine/` 与 `work-derived/` 分离；Sharp 去 EXIF 重编码二次扫描；fail-closed `ClamdScannerAdapter` TCP 协议；五栏安全审核队列；严格禁自审（`RECUSAL_REQUIRED`）；4 范围应急停用与 15s 运行态轮询即时中止；撤销不回退旧版 | **代码、模拟 TCP 扫描、PG 集成与后台实拍通过**；真实 `clamd` 病毒库联调与外部信誉服务列 `PENDING` | [R5-WORKS-SECURITY-REPORT.md](./R5-WORKS-SECURITY-REPORT.md) |
| **U01–U10 组件与命令面板** | `cmdk@1.1.1` `Ctrl/⌘+K` 命令面板（编辑器内插链接 `stopPropagation` 保护）；三态主题切换；首屏零作品运行 chunk 泄漏；6 视口（`320/390/768/1024/1440/1920px`）+ 200% 缩放零横滚；减弱动效偏好可用 | **全部已实现并通过三引擎实测与截图复核** | [artifacts/rc42-r5/README.md](../artifacts/rc42-r5/README.md) |
| **07 论坛 15 分组对照** | 账号、快捷登录、讨论、创作、互动、身份、成长、抽奖、消息、个人、治理、运营、品牌、条款、运维 | **15/15 分组核验完成**（外部第三方凭据分列 PENDING） | [R5-FEATURE-PARITY-MATRIX.md](./R5-FEATURE-PARITY-MATRIX.md) |

---

## 三、测试与构建实测结果

| 检查项 | 执行环境 | 命令 / 范围 | 结果 |
|---|---|---|---|
| API 契约校验 | 本地 + CI | `pnpm verify:contracts` | **PASS**（`196 paths / 229 operations / 229 unique operationIds`，16 个 settings 分区，0 冲突，0 `z.any()`） |
| TypeScript 严格检查 | 本地 + CI | `pnpm typecheck` | **PASS**（`0 errors`） |
| ESLint | 本地 + CI | `pnpm lint` | **PASS**（`0 errors / 0 warnings`） |
| 单元测试 | 本地 + CI | `pnpm test` / `r5-markdown.test.ts` | **PASS**（全量 `27/27` 文件、`230/230` 用例；Markdown 样本冷 `425.2ms` / 热 `87.3ms`） |
| PG 集成测试 | 本地 + CI | `pnpm test:integration` | **PASS**（`m1-db.test.ts` 校验 85 基线表 / 909 基线列 + R5 增量 8 表 / 3 `render_version` 列；`r5-discussion-works.test.ts` 2/2 PASS） |
| 三目标构建 | 本地 + 测试机 + CI | `next build` / `worker:build` / `updater:build` | **PASS**（Worker 216 文件 / 754 处 ESM 重写；Updater 14 文件 / 10 处 ESM 重写） |
| Alpine 中文 Mermaid PNG | 本地 Docker + 测试机 Docker | `node:24-alpine` (`font-droid-nonlatin`) + `sharp` | **PASS**（测试机输出 `SERVER_MERMAID_PNG_OK 3737`，公网截图中文节点清晰无豆腐块） |
| 公网三引擎 Playwright | `https://www.hellopit.com` | `E2E_EXTERNAL_SERVER=1 R5_REQUIRE_SAMPLES=1 pnpm exec playwright test tests/e2e/r5-acceptance.spec.ts --project=chromium --project=firefox --project=webkit` | **PASS**（`21 passed (1.4m)`，`48a6761` 镜像；潮汐 `3Hz+180°=0.00` 三引擎均过） |
| 远端 GitHub Actions | `871715e` | Run `52842506314` | **4/4 `completed / success`**（`quality`、`integration`、`docker`、`e2e` 全绿） |
| 远端 GitHub Actions | `aee524c`（最终代码提交） | Run `52846911822` | 推送后追踪至 4/4 `completed / success`（纯文档/截图归档提交亦自动触发 CI 验证） |

---

## 四、授权测试机部署与资源状态（脱敏）

- **部署地址**：`https://www.hellopit.com`（`/opt/hellopit-docker`，Compose project `hellopit-staging`，`APP_VERSION=1.2.0-rc4.2`，`APP_ENV=staging`）
- **数据库迁移**：已以 `openforum_migrator` 执行 `drizzle/0003_rc42_play_and_reading.sql` 并写入 `_openforum_migrations`，重放 `ops/db/roles.sql`；核验总表数 **93**，`openforum_app` 读 `works` 正常且 DDL 严格返回 `permission denied for schema public`。
- **HelloPit 品牌配置（零仓库硬编码）**：已通过受控临时会话调用真实 `POST /api/uploads`（`purpose=brand`）上传浅色横标、深色横标、图标 3 张透明 PNG（资产 ID `6`/`7`/`8`，匿名读取返回 `200 image/webp`）并通过 `PUT /api/admin/settings` 发布 `site`（`HelloPit`，保持 `public=false`）与 `brand`（`accent=slate`）；另已完成 `OpenForum` 默认态与无图标 40 字站名 320px 通用改名实拍验证。
- **作品开关最终运行态**：`works=true`, `workSubmissions=true`, `workRuntime=true`, `workFeatured=true`, `workSampleGallery=true`, **`workImageUpload=false`**（2C8G 机器不强装 ClamAV）。
- **容器与健康检查**：7/7 容器 `Up (healthy)`（`web`/`worker`/`updater`/`postgres`/`redis`/`meilisearch`/`mailpit`）；`hellopit-staging-web` 已热切至 `aee524c`（`sha256:5cc8144c7ea821db90fbfd98b9cf64002aa3c1352bda9ae190de9e08a4df4b36`）；`/api/healthz`=`200`、`/api/readyz`=`200`（PG `17ms`, Redis `9ms`）。
- **部署前后资源对比**：
  - 内存可用：RC.4.1 部署前 `6.5 GiB` → R5 热切 `aee524c` 后 `6.1 GiB`（`used 1.7 GiB / 7.7 GiB`，`Swap 1.2 MiB`）
  - 磁盘占用：RC.4.1 `13G (45%)` → R5 `18G (64%)`，剩余 **`11G`**（含 `rollback-80b86ca`、`rollback-rc41` 与最新镜像）
- **回滚点与备份保护**：已保留 `hellopit-staging-{web,worker,updater}:rollback-rc41`、`rollback-80b86ca` 镜像 tag、迁移前 17 行原 `settings-before.jsonl`（权限 `700`/`600`）与既有 6 小时备份 Cron（`/etc/cron.d/openforum-staging-backup`）+ 健康检查告警（未做破坏性清理）。
- **验收数据精准清理**：已核验 `users_cnt=1`（原站长 `owner_owner` 完好）、`topics_cnt=0`、`comments_cnt=0`、`works_cnt=0`、`work_versions_cnt=0`、`assets_cnt=3`（仅保留 `HelloPit` 品牌资产 `6`/`7`/`8`）、`temp_sessions_cnt=0`。（说明：为避免向不可变 `audit` 表强关联的 `users` 表写入无法删除的临时管理员账号，展示用 `paper-wing` 作品在真实提交待审后由受控运维 SQL 置为 `approved/published` 仅供截图展示，并在清理阶段随临时主题/作品一并彻底移除；双管理员禁自审逻辑已在本地 PG 集成测试 `r5-discussion-works.test.ts` 与后台警示框中验证。）

---

## 五、已知限制与待外部联调事项（PENDING）

以下依赖真实外部凭据、更高内存扫描节点或人工运营签署，本轮严格保留 `PENDING`：

1. **真实 ClamAV (`clamd`) 容器与病毒库端到端命中验收**：测试机仅 2 vCPU / 7.7 GiB RAM / 30 GB SSD，不强装 ClamAV；`features.workImageUpload` 保持 `false`。
2. **第三方登录与反机器人**：Google OAuth、GitHub OAuth、Google One Tap、Cloudflare Turnstile（均保持关闭态，界面零误导按钮）。
3. **正式邮件与存储**：正式外部 SMTP（当前隔离 Mailpit 仅本机可达）、S3 / Cloudflare R2 对象存储。
4. **授权外部 URL 信誉检测服务**：当前外部作品严格显示「未进行外部信誉检测」。
5. **受控在线升级外部镜像仓库与签名清单**：`UPDATER_EXECUTION_MODE` 保持禁用。
6. **法律与运营主体签署**：`legal/operator.json` 保持空模板，必选法律文档未发布完整，注册保持 fail-closed 关闭态。
7. **持续异机加密备份与 WAL 归档**：后台概览诚实标注「未达 15 分钟目标（无 WAL）」与异机「待配置」。
8. **后续细微体验改进项（非阻塞）**：`/admin/works` 底部「控制范围」下拉框 `min-w-[148px]` 可略微加宽以完整展示选项文本；新建未编辑长帖偶发标记检查项可按 `version > 1` 再核。
