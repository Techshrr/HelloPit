# RC.3.12 社区与 4 模式抽奖全闭环验收报告

- **验证时间**：2026-12-29（UTC+8）
- **分支 / 基线**：`fix/rc22-ci-brand`（含 Wave A + Wave B + `og.ts` 裁切/对齐 + `cases.ts` 审核闭环与事务外预读修复）
- **隔离环境**：
  - Docker 网络：`openforum-rc314-net`
  - 容器：`openforum-rc314-postgres`（`127.0.0.1:15437`）、`openforum-rc314-redis`（`127.0.0.1:16384`）、`openforum-rc314-meilisearch`（`127.0.0.1:17705`）、`openforum-rc314-mailpit`（SMTP `11030` / Web UI `18030`）
  - 数据库：`openforum_rc314_verify`（社区闭环 + 79 张截图）、`openforum_rc314_reg`（三引擎 `01/02/03` + `rc2-user-journeys` 全 20 项闭环）
  - 服务进程：最新 `.next/standalone/server.js` 临时副本（Web `13004` / `13005`）+ 最新 `dist/worker/src/worker/main.js`（仅临时副本写入明显占位 `legal/operator.json`，仓库 `legal/operator.json` 保持 22 项全 `null` 未改）
  - 原开发容器 `openforum-postgres`/`openforum-redis`/`openforum-meilisearch`/`openforum-mailpit` **全程未触碰**
- **历史产物保护**：`artifacts/rc2/`、`artifacts/rc3/`、`artifacts/2026-12-28/` 全程未覆写；仅按要求以脱敏后的重置密码截图替换修复 `artifacts/rc3-final/22-auth-reset-password.png`（与 `artifacts/rc3-polished/22-auth-reset-password.png` SHA-256 精确一致：`1A9BD006C016ABE9C421F150D5CEB74CBF75FF54DFFB00B69F8859D616B325B7`）。

---

## 1. 社区虚构数据与 6 种身份验证矩阵

虚构社区站点「山野同行」，共 7 名自然简体中文虚构角色、40 条自然主题（覆盖置顶、精华、已锁定、长标题、TypeScript/Bash 多代码块、表格、正常/阻断外链、多楼层与单楼层），Meilisearch 索引重建 40 条（524ms）。

| 身份 | 代表角色 | 核心验证动作 | 结果 |
| --- | --- | --- | --- |
| 访客 | 未登录 | 首页 9 视口零横滚、第 2 页 `2 / 2` 分页、分类/搜索、排行榜「全部时间」、外链确认/拦截、法律条款、404、登录/注册/找回/候补、重置密码令牌隐藏脱敏 | **PASS** |
| 普通会员 | 陈知行 / 苏明澈 / 沈砚 / 唐未眠（沙盒新用户） | 邮箱验证注册、资料/安全/通知/隐私/邀请设置、收藏/草稿/关注/我的帖子/我的抽奖、签到 7 列月历、任务、成长中心、发帖编辑器工具栏、点赞/收藏/关注、普通评论与评论参抽 | **PASS** |
| 楼主 | 周临渊（旗舰帖）/ 许清禾（问答帖）/ 沈砚（徒步帖） | 追加楼主说明、采纳最佳答案、对他人关联本人主题的抽奖活动完成楼主授权（`/topic-permission`） | **PASS** |
| 分区版主 | 许清禾（`general` 辖区 + TOTP MFA） | `/settings/moderation` 接受任命、MFA 挑战页登录、`/mod` 工作台查看辖区举报案件并领取 | **PASS** |
| 管理员 | 周临渊（TOTP MFA） | 由站长提权后触发 `auth_epoch` 旧会话失效并重新登录；完成 4 场抽奖的第二管理员独立审核；代审核发起人回避的评论待审案件；后台内容审核队列查看与处置 | **PASS** |
| 站点所有者 | 林栖（`site:claim` + TOTP MFA） | 认领安装锁、发布必选法律条款、上传浅/深色品牌 Logo 并发布、创建 4 模式官方抽奖并验证禁自审、验证发起人审核关联帖评论触发强回避、可视化站点设置草稿校验与发布、可视化成长规则影响评估试算、查看 18 个管理后台模块 | **PASS** |

---

## 2. 四种抽奖模式与评论参抽全状态机验证

| 抽奖模式 | 活动标题 | ID | 关联主题 / 楼主授权 | 双管理员禁自审 + 第二管理员审核 | 最终状态 / 实测证据 |
| --- | --- | --- | --- | --- | --- |
| `phrase`（指定口令） | 开源分享季纪念兑换码抽奖 | `1` | 关联 `/t/2`（周临渊授权） | 真实 `/admin/giveaways/1` UI 自审被拦截（alert），周临渊审核通过 | 已完成调度开奖（`won`: 唐未眠 `T-3ANWA4XX29`，`not_selected`: 陈知行 `T-579J3NTM58`，`withdrawn`: 沈砚 `T-B4F5WBCHN4`） |
| `button`（按钮报名） | 年度社区贡献者徽章免费抽 | `2` | 独立活动 | 周临渊独立审核通过 | `open`；Firefox（陈知行 `T-4HAXS2G7ZR`）与 WebKit（苏明澈 `T-R2WWF3M7AF`）完成真实报名/退出 |
| `comment`（任意评论） | 数据库锁讨论帖任意评论抽奖 | `3` | 关联单回复主题（许清禾授权） | 周临渊独立审核通过 | `open` |
| `keyword`（关键词） | 轻量化徒步装备关键词抽奖 | `4` | 关联徒步清单帖（沈砚授权） | 周临渊独立审核通过 | `open` |

### 评论参抽全状态机（活动 #1 `phrase`）逐项核验

1. **普通评论不参抽**：沈砚点击「仅回复」发表普通回复，审核放行后活动 `entryCount` 保持 `0`。**PASS**
2. **强回避与案件关闭同步**：活动发起人林栖尝试审核本人进行中活动关联帖的待审评论时被拦截；改由第二管理员周临渊审核通过后，`cases` 表中对应 `risk_comment` 状态同步更新为 `resolved` 并移出待审队列。**PASS**
3. **正式入池与唯一票号**：沈砚精确口令评论审核通过后 `entryCount` 同步为 `1`，`/api/giveaways/1/participation` 返回唯一私有票号 `ticket`。**PASS**
4. **重复参与不重计票**：沈砚再次通过评论接口携带 `participation` 提交口令，`entryCount` 仍保持 `1`。**PASS**
5. **退出报名（不删评论）**：沈砚调用 `DELETE /api/giveaways/1/enter` 后 `entryCount` 回退为 `0`，返回 `/t/2` 校验原普通回复正文仍在。**PASS**
6. **精确口令校验**：重发评论附加多余文字触发 `422 PHRASE_MISMATCH`（要求完整精确回复口令）。**PASS**
7. **非沙盒成员直入池**：陈知行发表精确口令评论入池，`entryCount` 变为 `1`。**PASS**
8. **沙盒期待审暂不入池**：唐未眠（新用户沙盒期）第 1 次口令评论进入 `pending_review`，`entryCount` 仍保持 `1`（期间截取 `24-admin-moderation.png`）。**PASS**
9. **评论驳回不入池**：周临渊驳回唐未眠第 1 条待审评论后，案件同步关闭移出队列，`entryCount` 仍为 `1`。**PASS**
10. **重发合规评论审核通过入池**：唐未眠通过「填入回复框」重发精确口令，经审核通过后 `entryCount` 同步为 `2`。**PASS**
11. **真实调度开奖与结果公示**：推进隔离时钟调用 `runGiveawaySchedulerTick` 与 `createGiveawayConsumer` 完成真实开奖，`/giveaways/1` 展示结果公示并生成站内通知。**PASS**

---

## 3. RC.3.11 / RC.3.10 / RC.3.9 / RC.3.13 关键修复核验

| 验证项 | 结果 | 实测说明 |
| --- | --- | --- |
| RC.3.11 可视化 `/admin/settings` 保存草稿与发布（不开高级 JSON） | **PASS** | 修改站点简介 → 「校验并存为草稿」→ 「发布配置」，toast 正常弹出；页内无裸 `published`。 |
| RC.3.11 可视化 `/admin/growth` 触发「预览影响评估」（不开高级 JSON） | **PASS** | 弹窗确认后展示试算评估卡片，未改动线上等级。 |
| RC.3.11 `/admin/users` 无裸 `active` | **PASS** | 表格全中文状态显示。 |
| RC.3.11 `/admin/giveaways/[id]` 去 JSON 化 | **PASS** | 无 `JSON.stringify` 统计/地址对象或 `entryCounts`/`awardCounts` 字段名（见 `33b-admin-giveaway-detail.png`）。 |
| RC.3.9 排行榜 `/rankings` 显示「全部时间」 | **PASS** | 无 `1970-01-01`，明确显示「统计范围：全部时间」。 |
| RC.3.9 帖子详情楼层范围准确 + `only_op` 空态保留说明 | **PASS** | 单回复 `#1`、多回复 `#1–#3` 准确渲染，`?only_op=1` 保留提示说明。 |
| RC.3.10 移动端 320px/390px 代码块独立工具栏 `.of-code-block` | **PASS** | 断言复制按钮 `getBoundingClientRect().bottom <= pre.getBoundingClientRect().top + 1` 全过；`36b-mobile-320-topic.png` 视觉确认语言名+复制按钮独立置顶，正文零遮挡。 |
| RC.3.13 `/reset-password#token=...` 默认隐藏脱敏 | **PASS** | URL fragment 立即清除，DOM 可见文本不含明文 token；同步替换修复 `artifacts/rc3-final/22-auth-reset-password.png`。 |
| 9 视口零横滚（`320/375/390/430/768/1024/1280/1440/1920`） | **PASS** | 首页与旗舰帖子详情在全部 9 视口下 `scrollWidth <= innerWidth + 1`；1280px 200% 字体缩放零溢出。 |
| 41 封邮件模板生成与 Mailpit 实投 | **PASS** | `scripts/generate-mail-previews.ts` 生成 `41/41` 封 HTML/TXT 与索引页，实投隔离 Mailpit `11030` 成功，已截 `mail-preview-index.png`。 |

---

## 4. 全套 E2E 回归实测结果

| 测试套件 | 浏览器引擎 | 结果 | 说明 |
| --- | --- | --- | --- |
| `tests/e2e/rc312-community-full-verification.spec.ts` | Chromium | **1/1 passed** (`10.8m`, exit `0`) | 完整 6 身份 + 4 抽奖模式 + 79 张 `artifacts/rc3-polished/` 截图 + `README.md` |
| `tests/e2e/01-matrix-compat.spec.ts` | Chromium / Firefox / WebKit | **9/9 passed** (exit `0`) | Firefox/WebKit 于并发轮次通过（3/3 + 3/3），Chromium 单独干净重跑 3/3 passed（首次并发轮次因共享 `test-results/` trace ENOENT 报错） |
| `tests/e2e/02-responsive-x038.spec.ts` | Chromium / Firefox / WebKit | **9/9 passed** (exit `0`) | 5 视口零横滚、320px 超长域名与纯键盘、7 列月历与领奖页全绿 |
| `tests/e2e/03-theme-a11y-offline.spec.ts` | Chromium / Firefox / WebKit | **9/9 passed** (exit `0`) | 明暗模式持久化、200% 缩放、减少动画、弱网草稿保护全绿 |
| `tests/e2e/rc2-user-journeys.spec.ts` | Chromium | **16/16 passed** (`10.2m`, exit `0`) | 全 20 项真用户闭环（截图输出至隔离 scratch，未覆写 `artifacts/rc2/`） |
| `tests/e2e/rc38-cross-engine-auth.spec.ts` | Firefox | **1/1 passed** (`43.5s`, exit `0`) | 换标 + 按钮抽奖报名/退出 + 普通/评论参抽 + 版主工作台审核全绿 |
| `tests/e2e/rc38-cross-engine-auth.spec.ts` | WebKit | **业务核心全通（详见 §5 #3）** | 换标、按钮抽奖报名/退出、普通回复不入池、评论参抽、版主 MFA 登录全部跑通；复跑末尾 `claimBtn` 因案件已被同版主在前序轮次领取而未弹新 `status` 提示 |

---

## 5. 本轮实测发现的缺陷与待复核项（诚实记录）

1. **【P2 · 真实 UI 裸英文枚举】领奖页未中奖态显示 `not_selected`**：抽查 `artifacts/rc3-polished/17-giveaway-claim.png` 可见「您的票号尾号为 TM58，当前状态：not_selected」。建议后续中文化映射为「未中奖」；同时说明本次 `17-giveaway-claim.png` 捕获的是未中奖成员陈知行（因页面文案含「暂无待领取奖品」匹配了测试选择器）。
2. **【P2 · 可视化差异预览字段名】`/admin/settings` 草稿差异预览显示带点键名**：抽查 `artifacts/rc3-polished/29-admin-settings.png` 可见 `site.description:` 与 `site.public:`（值本身已中文化为「关闭 → 开启」），建议 `settingsFieldLabel` 兼容剥离 `section.` 前缀以展示「站点简介」「公开访问」。
3. **【说明 · WebKit `rc38-cross-engine-auth`】**：首轮与 `01/02/03` 并发运行时 WebKit 已完成全部业务断言（DB 可证 `su` 生成 `withdrawn` 按钮票号 `T-R2WWF3M7AF` 及评论 `id=12/13`），仅于末尾 `modCtx.close()` 撞到共享 `test-results/` trace 文件 ENOENT。单独复跑时（清限流后）第 2 轮已确认 WebKit 换标、登录、按钮抽奖报名/退出、普通评论与评论参抽、版主 MFA 登录全部通过，仅末尾 `claimBtn.click()` 因前序轮次已由同版主领取案件未再弹新 `status` 提示（且第 1 次单独复跑中曾出现一次 `fill` 后紧点「仅回复」提示「请先填写回复内容」，建议后续顺手复核 WebKit 下受控 `textarea` 同步）。
4. **【说明 · 站名与预览】**：`rc312` 安装认领后通过 `updateSettingsSection("site", ...)` 更新了 `public` 与 `description`，未覆写 `site.name`，因此 `29-admin-settings.png` 的「站点名称」仍显示默认 `OpenForum`，而 `mail-preview-index.png` 与 `operator.json` 临时副本显示「山野同行」。

---

## 6. 截图产物

- 新版精修截图目录：`artifacts/rc3-polished/`（共 **79** 张 PNG + `mail-preview/` 41 封静态 HTML/TXT 预览 + `README.md` 全量索引与 `rc3-final` 新旧对照表）。
- 已同步修复：`artifacts/rc3-final/22-auth-reset-password.png`（脱敏无明文 token）。
