# HelloPit · OpenForum v1.2 RC.4.2 R5 — 互动作品安全验收报告

> 对应规范：`05-作品安全.md`、`06-安全验收.csv`（S01–S16）。  
> 核心原则：**零执行权默认、fail-closed 扫描器、私有隔离原件与双扫重编码派生副本分离、审核员不可跳过技术检测、运行状态撤销即止且不自动回退旧版**。

## 一、S01–S16 逐项核验状态

| 编号 | 验证场景 | 当前状态 | 源码与测试证据 | 说明 / 限制 |
|---|---|---|---|---|
| S01 | 站内执行范围 | 已实测通过（本地） | `src/modules/works/modules-registry.ts`、`src/contracts/works.ts`、`tests/unit/r5-works-security.test.ts` | 仅白名单 4 模块（`paper-wing`、`tide-lab`、`note-pick`、`color-keep`）与无代码 2–8 步演示，零 `eval`/动态远程脚本/任意 iframe |
| S02 | 图片完整路径 | 已实测通过（模拟扫描器） | `src/modules/works/media-security.ts`、`src/worker/jobs/work-media-scan.ts`、`r5-works-security.test.ts` | 原件→扫描→Sharp 去 EXIF/ICC 重编码静态 PNG/WebP（≤1920）→二次扫描→入 `pending_review`；**真实 ClamAV 病毒库联调待外部或大内存节点** |
| S03 | 私有隔离区 | 已实测通过（本地） | `src/app/api/work-media/[id]/route.ts`、`src/modules/works/media-security.ts` | `work-quarantine/` 与 `work-derived/` 严格分离于 `public/` 与常规 `UPLOAD_DIR`；`/api/work-media/[id]` 仅读派生副本，绝不返回原件；`realpath` 防穿越 |
| S04 | 类型与配额 | 已实测通过（本地） | `src/modules/works/media-security.ts`、`r5-works-security.test.ts` | 仅静态 JPEG/PNG/WebP；≤5 MiB/张、≤1200 万像素、≤9 张/版、≤25 MiB/版；拒绝假图/SVG/GIF/动图 WebP/HTML |
| S05 | 扫描判定 | 部分通过（TCP 协议模拟已测 / 真实 ClamAV 待联调） | `src/modules/works/scanner.ts`、`r5-works-security.test.ts` | `ClamdScannerAdapter` 实现真实 TCP `zVERSION\0` + `zINSTREAM\0` 协议并用本地模拟 TCP 服务验证无害合成 `FOUND` 命中与 `db_stale`；**仓库零 EICAR 字符串；真实 `clamd` 镜像联调列为 PENDING** |
| S06 | 依赖不可用 | 已实测通过（本地） | `src/modules/works/scanner.ts`、`r5-works-security.test.ts` | `CLAMD_HOST` 未配置、连接失败、超时、畸形响应或病毒库龄 >48h 均严格 fail-closed 返回 `unavailable` / `db_stale`，绝不签发 `clean`/`ready`；原论坛功能不受影响 |
| S07 | 展示内容审核 | 已实测通过（本地） | `src/ui/admin/views/WorksModerationView.tsx`、`src/ui/moderation/ModWorkbenchClient.tsx`、`src/modules/works/service.ts` | 审核员仅看派生副本（含 `pending_review` 待审副本），禁止跳过技术检测；五栏分列展示；无收集口令/付款输入 |
| S08 | Agent 演示 | 已实测通过（本地） | `src/ui/works/NotePickAgent.tsx`、`src/modules/works/modules-registry.ts`、`r5-works-security.test.ts` | 纯本地规则拆解，明确标注「规则演示 · 数据仅在本地处理（未接入大模型，无账号/网络权限）」；体验引用仅接受 `itemCount`/`unassignedCount` 整数，拒绝任意原文 |
| S09 | 离站路径 | 已实测通过（本地） | `src/modules/works/external-guard.ts`、`src/ui/works/WorkDetailPanel.tsx` | 复用 `normalizeOutboundUrl` 与 `/jump?to=` 确认页；仅 HTTPS；拒短链、私密 IP、25 类安装包；零服务端抓取/预取；显式标注「外部网站（离开本站，目标内容可能变化）」与「未进行外部信誉检测」 |
| S10 | 外站时效 | 已实测通过（本地） | `src/modules/works/external-guard.ts`、`src/ui/works/WorkDetailPanel.tsx`、`r5-works-security.test.ts` | 7 天复核过期与 `flagged` / `domain` 停用均拦截入口；`WorkDetailPanel` 严格依据 `externalGuard.allowed` 控制链接渲染（修复 P0-2） |
| S11 | 版本变更 | 已实测通过（PG 集成） | `src/modules/works/versions.ts`、`tests/integration/r5-discussion-works.test.ts` | 参数/素材/链接变更须建新版重审；新版待审不替换已发布版；并发审批 `expectedVersion` 乐观锁返回 `409 VERSION_CONFLICT`；作者与所有者均禁自审（`RECUSAL_REQUIRED`） |
| S12 | 举报和停用 | 已实测通过（源码 + 本地） | `src/app/api/admin/works/controls/route.ts`、`src/ui/works/WorkDetailPanel.tsx`、`PaperWingGame.tsx` | 版主按辖区暂停/审批，管理员支持 `work`/`module`/`domain`/`digest` 四范围停用与恢复；运行态全部 5 款模块每 15s 轮询 `/api/work-versions/{id}/runtime-status`，停用返回 `{ allowed: false }` 立即卸载中止（修复 P0-1） |
| S13 | 全局回退 | 已实测通过（PG 集成 + 实机公网） | `tests/integration/r5-discussion-works.test.ts`、`artifacts/rc42-r5/after-works-disabled-{home,samples}-1440.png` | 关闭 `features.works` 等 6 项开关后回退纯论坛，历史主题与讨论保持可读，`/samples` 诚实展示「官方体验示例页暂未开启」 |
| S14 | 恢复复核 | 已实测通过（PG 集成） | `src/modules/works/versions.ts`、`r5-discussion-works.test.ts` | 撤销当前版本后置 `current_version_id=NULL` 且 `display_status='paused'`，**绝不自动回退**到历史旧版 |
| S15 | 资源与积压 | 测试机 2C8G 策略已实测 | 测试机稳态资源与 `docker stats` | 官方 ClamAV 容器最低 3 GiB / 推荐 4 GiB，测试机为 2 vCPU / 7.7 GiB RAM / 30 GB SSD；部署 R5 后稳态可用内存 `6.2 GiB`、剩余磁盘 `11 GB`（62%）；**测试机不强装 ClamAV，严格保持 `features.workImageUpload = false`** |
| S16 | 发布说明 | 已实测通过（源码 + 公网截图） | `src/ui/works/WorkDetailPanel.tsx`、`artifacts/rc42-r5/after-admin-works-1440.png` | 区分「本地互动演示」「图片检测未发现已知威胁（仅限已过审派生封面）」「外部网站」「未进行外部信誉检测」，绝无「绝对安全」「无毒认证」等误导措辞 |

## 二、2C8G30GB 测试机 ClamAV 预算与部署策略

- 依据 ClamAV 官方容器资源要求（最低 3 GiB RAM / 优选 4 GiB RAM）与当前测试机资源（2 vCPU / 7.7 GiB 总内存，当前 7 容器稳态仅占约 `367 MiB`，但剩余磁盘 `16 GB` 需留足构建、加密备份与回滚镜像空间）：
  - 本轮测试机 **不安装 ClamAV 容器**；
  - `features.workImageUpload` 保持 **`false`**（仅开放文字/无代码步骤演示及 4 款平台受控模块）；
  - 后续若接入独立扫描节点或升级至 ≥ 16 GB RAM 服务器，仅需配置 `CLAMD_HOST` / `CLAMD_PORT` / `WORK_SCANNER_MAX_DB_AGE_HOURS=48`、用官方无害防病毒测试文件完成真实命中验收后再开启 `workImageUpload`。

## 三、待外部联调 / 未验证事项（PENDING）

- 真实 `clamd` 容器与最新病毒库对官方标准测试文件的端到端命中验收（PENDING）
- 授权外部 URL 信誉服务接入（PENDING，当前严格显示「未进行外部信誉检测」）
- 独立隔离域下的用户自定义代码/容器沙箱与真实联网 Agent（按 `05-作品安全.md` 属后续独立评审范围，本轮禁止启用）
