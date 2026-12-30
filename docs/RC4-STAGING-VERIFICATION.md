# OpenForum v1.2 RC.4 · `https://www.hellopit.com` 真机验收报告（脱敏）

- **目标地址**：`https://www.hellopit.com`（运行基线：`80b86cac531e50d3df2febdb5fcb783b9e9d1597`）
- **验收方式**：本地 Playwright 浏览器直连公网 HTTPS 域名 + SSH 局部隧道访问隔离 Mailpit 验证真实异步邮件 + 服务器容器重启与持久化复测
- **总体结论**：**11 项全量验收全部 PASS**；全程 **`consoleError=0`、`hydrationError=0`、`pageError=0`、`server5xx=0`、`failedRequest=0`**；未发现生产阻断 Bug。

---

## 一、全量功能验收矩阵

| 序号 | 验收模块 | 关键实测验证点与证据 | 结果 |
| --- | --- | --- | --- |
| 1 | **前台基础与响应式** | 私密态基线 `home=200`、`X-Robots-Tag: noindex, nofollow`、`/api/search` 返回 `site_private`、`/api/og/topic/{id}` 返回 `404`、未填 `legal/operator.json` 开启 `site.public` 被拦截（`400 VALIDATION_ERROR`）；`/`、`/?page=2`、`/?page=99`、`/c/general`、`/c/qa` 正常；`1440×900`（浅/暗）、`390×844`、`320×720` 全部零横向溢出 | **PASS** |
| 2 | **认证全流程** | 4 个虚构 `rc4qa_` 账号全部走真实 `/register` → Worker 异步发信入 Mailpit → `/verify-email` → `/complete-signup`；登录下发 `__Host-of_session`（`Secure; HttpOnly; SameSite=Lax; Path=/` 无 `Domain`）；退出后 `/api/account/profile` `401`；忘记密码 → 重置密码（URL fragment 与 DOM 零明文令牌）→ 另一浏览器旧会话立即失效（`401`） | **PASS** |
| 3 | **社区核心交互** | 个人资料修改、`/new` 上传 `640×360` 图片（转存 WebP `7,076 B`，公网 `/api/uploads/{id}` `200`，详情页 `naturalWidth=640`）、编辑主题、评论引用 `#1 → #2`、楼主追加说明/推荐回复/只看楼主、点赞/收藏/关注（主题与分类）、Worker 异步站内通知命中 | **PASS** |
| 4 | **搜索与成长体系** | 发帖后真实 Worker 自动同步 Meilisearch 并在测试公开窗口精确命中（`engine: "meilisearch"`, `degraded: false`）；今日签到 `+5 XP`、重复签到 `already: true`；未来/超 7 日补签 `422` 拒绝、昨日补签成功且 `xp: 0`、月配额耗尽 `409`；`/tasks` 界面领奖 `+10 XP`（累计 15 XP，流水 2 条）；`/rankings` 显示「全部时间」无 `1970-01-01` | **PASS** |
| 5 | **治理与双身份** | 委任 `rc4qa_mod`（已绑 TOTP MFA）为 `general` 分区版主并完成接受与 MFA 重登；`/mod` 仅显示本区案件不泄露 `qa` 跨版案件；越权领取 `qa` 案件返回 `403`；领取/裁决本人主题触发双身份利害回避（`403`, `recusal: true`）；正常裁决本区案件与第二管理员 `/admin/moderation` 队列正常 | **PASS** |
| 6 | **抽奖四模式与闭环** | `phrase` 缺口令 / `keyword` 缺关键词均 `400`；`phrase`/`comment`/`keyword`/`button` 四种模式创建完成；**创建者自审拦截** + **第二管理员审核开放**；普通评论不入池（`0`）、指定口令评论入池（`1`）；短周期 `button` 活动由真实 Worker 自动到期开奖 → 中奖通知 → 再认证自动回跳 → 点击「确认领取」`200` → 刷新保持 `claimed` → 未中奖页中文态且越权 `404`；另一短周期活动首轮放弃后第 2 顺位候补自动递补至 `offered` (`round=2`) | **PASS** |
| 7 | **外链与中文动态 OG** | 普通外链（`w3.org`）与风险测试域均停留 `/jump/{ref}` 提醒/拦截页不自动外跳；`https://www.hellopit.com/api/og/topic/{id}`（临时公开窗口）返回 HTTP `200`、`image/png`、精确 `1200×630`，中文清晰锐利无豆腐块；恢复 `site.public=false` 后复查立即返回 `404` | **PASS** |
| 8 | **管理后台与品牌修改** | 站长凭据内存读取 + 实时 TOTP 登录 `/admin` 核验概览/用户/版主/分类/设置/外观/邮件/审计/队列/升级器（`updaterMode="disabled"` 且无 `docker.sock`）；临时修改 `site.name` / `site.description` 访客首页实时生效，随后还原默认值 `OpenForum` 复核恢复 | **PASS** |
| 9 | **容器重启与持久化** | 执行 `docker compose -p hellopit-staging --profile dev --profile app --profile updater restart web worker` 恢复 `healthy` 后：公网 `/api/healthz` & `/api/readyz` `200`、重启前活跃会话访问 `/api/auth/me` 与 `/api/account/profile` 仍 `200`、先前上传图片 `7,076 B` SHA-256 逐字节一致、主题数据与追加说明完好无损 | **PASS** |
| 10 | **验收截图与脱敏核验** | 保存 8 张脱敏图至 `artifacts/rc4-staging/` 并逐张 `read_file` 人工视觉复核（无密码、Token、TOTP、明文兑换码） | **PASS** |
| 11 | **精确清理与基线还原** | 关闭 SSH `18027` 隧道（确认端口释放）；清理全部 `rc4qa_` 数据与测试图片（`/data/uploads` 残留 `0` 文件）；重建 Meilisearch 索引（`swapped: true`）；独立核验 `users=1`（仅站长）、`topics=0`、`assets=0`、`giveaways=0`、`settings` 全回初始 `rev=1`、`site.public=false`、`legal/operator.json` 22 项全 `null` | **PASS** |

---

## 二、加密备份与独立隔离库恢复演练实测

- **加密备份产物**：`openforum-backup-2026-12-29T21-03-59-709Z-acc45b`（`logical_pg`, `AES-256-GCM`, `96K`, 耗时 `1,121 ms`, 86 表 / 0 附件）
- **配置加密快照**：`config-2026-12-29T21-04-01Z.tar.gz.enc`（`AES-256-CBC+PBKDF2`, `2,032 B`, 解密核验含 `.env` 与 `Caddyfile`）
- **隔离恢复演练**（目标库 `openforum_restore_drill` `public` + `/tmp/openforum-restore-drill-uploads`，未触碰 `openforum` 主库）：
  - `checksumVerified: true`、`allTableCountsMatched: true`（**86/86 表一致**，82 行数据，0 失配）
  - 附件校验：`0/0` 一致
  - 实测耗时：`1,756 ms`（**更正口径说明**：原记“RPO 实际 `7 s`”仅为新建备份后立即校验的**样本年龄** `backupAgeSeconds`，**不代表持续 RPO**；在无持续 WAL 归档下，实际可保证 RPO 等于计划备份间隔。RC.4.1 已将计划间隔设为 `21600s`/6 小时并完成 6 类真实附件 + 7/7 配置快照恢复核验，详见下文第六节与 `docs/RC4.1-HARDENING-REPORT.md`。）
  - 演练库与临时附件目录已清理，历史加密备份保留于 `/var/backups/openforum`。

---

## 三、最新线上资源占用快照（验收清理后独立核验）

- **主机资源（2 vCPU / 7.7 GiB RAM / 2 GiB Swap / 30 GB 系统盘）**：
  - 内存：`1.2 GiB / 7.7 GiB` 已用（`6.5 GiB` 可用）；Swap：`948 KiB / 2.0 GiB`
  - 磁盘：`11 GB / 30 GB` 已用（`40%`，**`17 GB` 可用**）
  - 负载：`0.92, 0.80, 0.72`
- **容器占用（`docker stats --no-stream`）**：
  - `web`：CPU `3.32%` | `122.3 MiB / 1 GiB` (`11.95%`)
  - `worker`：CPU `16.23%` | `55.93 MiB / 768 MiB` (`7.28%`)
  - `updater`：CPU `6.59%` | `19.53 MiB / 384 MiB` (`5.09%`)
  - `postgres`：CPU `0.54%` | `68.78 MiB / 1 GiB` (`6.72%`)
  - `redis`：CPU `0.70%` | `3.92 MiB / 256 MiB` (`1.53%`)
  - `meilisearch`：CPU `0.07%` | `54.97 MiB / 1 GiB` (`5.37%`)
  - `mailpit`：CPU `0.00%` | `19.55 MiB / 128 MiB` (`15.27%`)
- **公网探针**：`https://www.hellopit.com/api/healthz` HTTP/2 `200`；`/api/readyz` HTTP/2 `200`（`database: ok 16ms`, `redis: ok 8ms`）。

---

## 四、脱敏验收截图清单（`artifacts/rc4-staging/`）

1. `01-home-1440-light.png`（桌面浅色首页）
2. `02-home-1440-dark.png`（桌面暗色首页）
3. `03-home-390-mobile.png`（390px 移动首页）
4. `04-topic-detail-with-image.png`（帖子详情含上传图、独立工具栏代码块、楼主追加与推荐回复、引用楼层）
5. `05-giveaway-detail.png`（活动详情）
6. `06-giveaway-claim.png`（已领取待履约脱敏态，未展开明文兑换码）
7. `07-admin-overview.png`（管理后台概览）
8. `og-topic-sample.png`（真实 Alpine 容器生成 `1200×630` 中文动态 OG 分享图）

---

## 五、非阻断性上线提示与边界说明

- **初始必选法律文档均为 `draft`**：新部署后若需开放真实用户注册，站长须先填写服务器 `legal/operator.json` 并在 `/admin/legal` 发布必选法律文档（`terms`、`privacy`、`guidelines` 等），否则 `/complete-signup` 会合规拦截。
- **私密态行为（`site.public=false`）**：搜索接口返回 `site_private`、动态 OG 接口返回 `404`；待主体签署并开启公开访问后自动开放。
- **未验证外部项**：Google OAuth/One Tap、GitHub OAuth、Turnstile、正式 SMTP、Cloudflare R2、授权外部镜像仓库、异机备份目标均因未提供凭据保持关闭/`PENDING`，详见 `docs/RC4-PROVIDER-STATUS.md`。

---

## 六、RC.4.1 增量真机验收摘要（`1134218ce9641b1da1f1ce3817511c21bfa15ebe`）

- **公网三引擎回归**：`E2E_EXTERNAL_SERVER=1 E2E_BASE_URL=https://www.hellopit.com` 实跑 `tests/e2e/rc41-hardening.spec.ts` → Chromium / Firefox / WebKit **15/15 PASS**（`1.0m`，exit 0）。
- **6 类真实附件 + 7/7 配置快照隔离恢复演练**：`openforum-backup-2026-12-30T12-49-33-282Z-902f35`（`avatar-sample.png` 99B、`logo-sample.png` 135B、`post-sample.png` 158B、`post-sample.jpg` 161B、`small-meta.json` 222B、`large-blob.bin` 1,258,291B）；`snapshot-manifest.json` 7/7 `complete=true`；隔离库 `openforum_rc41_restore_drill` `86/86` 表一致、`6/6` 附件一致且宿主机 `sha256sum` `diff -u` 100% 匹配；`backupAgeSeconds=6s`（仅样本新鲜度）、`scheduledBackupIntervalSeconds=21600s`、`guaranteedRpoSeconds=21600s`（`exceeds_target_without_wal`）、`restoreScriptDurationSeconds=2.051s`、`remoteOffsite="pending_unconfigured"`。
- **权限隔离与健康检查告警**：`web` 容器仅可读 `/data/backups/status.json`，访问目录与快照均 `Permission denied`；真实巡检 `exit 0`，模拟过期/失败 `status.json` `exit 2` (`critical`)。
- **双态截图与精准清理**：新增 `artifacts/rc41-staging/` 25 张脱敏截图（10 空态 + 12 有内容前台 + 3 后台）；验证 6 视口（320/390/768/1024/1440/1920）零溢出、Tab `2px solid` 焦点环、暗色切换、200% 缩放等效 `720px` 零溢出、首页/`/giveaways`/`/ruling`/`/rankings` 超单页分页无重复；清理后 `users=1`、`topics=0`、`giveaways=0`、`rulings=0`、`owner_sessions=0`、`site.public=false`、`giveaways=false`。详报见 `docs/RC4.1-HARDENING-REPORT.md`。
