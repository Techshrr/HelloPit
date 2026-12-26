# 13 · HTTP 实施约定
contracts/openapi.json 为 OpenAPI 3.1 草案。server=/api，路径不重复加前缀。routes.def 为可读清单，? 表示可选，未注类型为字符串。G 公开或持特定挑战，U 有会话，R 近期认证，M 版主及以上，A 管理员及以上，O 所有者，I 内网。权限是最低要求，另验资源、案件、二步、状态与 07。G 不意味着可匿名读取受控对象。/auth/context 获取匿名 CSRF 与配置，no-store。敏感挑战响应同样 no-store。
 
JSON 成功 `{"ok":true,"data":{"id":"42","version":1,"status":"published","floor":31,"location":"/t/8?page=2#floor-31"}}`。错误 `{"ok":false,"error":{"code":"VERSION_CONFLICT","message":"内容已更新，请比较后重试","requestId":"req_demo","details":{"currentVersion":4}}}`。POST 异步 202、OAuth GET 回调 303、其他默认 200。二进制、MD、SSE、JSON 导出不套信封。写请求由客户端统一附带 X-CSRF-Token，原生表单由同源适配层验证隐藏域。所有 POST 附 Idempotency-Key，按主体、方法、路由和键唯一保留 24 小时；相同参数返回原资源状态，不重发凭据或恢复码，安全挑战重放拒绝。不同参数 409。禁止保留密码派生的请求指纹或原始响应，敏感操作以短期挑战 ID 做去重。PATCH、发布配置、采纳使用带引号的版本 If-Match，缺失 428，冲突 409。草稿写入 content.baseVersion=0 为新增，其他值比对已有版本。
 
|HTTP|典型码|客户端行为|
|---|---|---|
|400/413/415|VALIDATION_ERROR、TOO_LARGE、UNSUPPORTED_MEDIA|展示字段及限制，保留草稿|
|401/403|UNAUTHORIZED、FORBIDDEN、CSRF_INVALID、REAUTH_REQUIRED|重新认证或刷新挑战，不重放敏感表单|
|404/410|NOT_FOUND、TOKEN_EXPIRED|统一不可见或申请新链接|
|409|VERSION_CONFLICT、POLICY_CHANGED、INVITE_REQUIRED、INVITE_INVALID、IDENTITY_CONFLICT、INSUFFICIENT_POINTS|比对、补码、原账号重新授权或刷新余额|
|429|RATE_LIMITED、SANDBOX_RESTRICTED|读 Retry-After，服务端重新判定|
|500/503|INTERNAL_ERROR、MAINTENANCE_MODE、DEPENDENCY_UNAVAILABLE|展示请求编号，GET 可退避，写入按幂等键查结果|
 
## 有意开放的结构
OpenAPI 固定 HTTP 方法、路径、封套与核心字段。Page.items、Record.fields、批处理和按配置变化的对象在 M1 用下表细分为 Zod 判别联合并回写 OpenAPI，不能直接接受任意 JSON 或整行数据库输出。所有输入 strict，未知字段拒绝，数组限定长度，文本约束对照 03–09。只读公开数据不用返回 viewer 私有字段。
 
|对象|允许字段与规则|
|---|---|
|Page|items、page、pageSize、hasMore，total 可选。主题行 id/title/category/author/tags/replyCount/lastVisibleFloor/lastBumpAt/flags，回复行为 Comment 或仅 floor/status 的占位；通知 id/kind/link/readAt；审计 time/actor/action/target/result/requestId|
|Flow.next|login、verify_email、complete_signup、mfa、link、waitlist、reauth、done；redirect 只返回安全本站路径；OAuth start 单独允许固定授权端点|
|profile.prefs|reply、mention、accepted、featured、subscribed 各取 off/instant/daily，growth 与 giveaway 取 off/instant；choices 只含 identityPrompt、telemetry、analytics 布尔|
|draft.content、signals|title/body/categoryId/tagIds/assetIds/aiAssisted/baseVersion；遥测只许 readToken、pasteRatio 0–1、editCount 0–1000|
|targetType|topic/comment 对应互动，关注另支持 category/tag，举报另支持 user；value=like/dislike/none；only_op=0/1；sort=active/latest/hot/featured|
|分类、标签、徽章、公告 fields|分别为 slug/name/description/icon/color/position/isQa/status，slug/name/aliases/status，slug/name/icon/color/priority，title/body/startsAt/endsAt/categoryId/status。仅准受信图标枚举|
|moderation.action|approve/reject/hide/restore/fold/unfold/lock/unlock/pin/unpin/feature/unfeature/move；params 仅 targetType、until、categoryId；versions 按目标 ID；decision 为 confirm/dismiss/uphold/overturn 按案件细分|
|users.action|restrict/unrestrict/ban/unban/revokeSessions/adjustReputation，params 仅 caseId、until、delta，自动记录原因。权限变更走独立 role|
|settings、integrations|settings.json 已列分区，mode=draft/publish/revert，回退取 revision。认证与存储的 secret 从运行环境注入；SMTP 用 10 中界定字段，secret 只写。集成响应仅 enabled/configured/lastCheckedAt/errorCode|
 
### 联调样例
POST /api/topics/8/comments，已登录，JSON `{"body":"问题解决了，补一条版本信息。","aiAssisted":false,"assetIds":[]}`，携同源头、CSRF 和新幂等键。回 200 见首例。若 pending_review，不给 floor、跳本人稿件。相同键重复提交不产生第二个楼号。使用他人 ID 编辑返回 403 或隐藏资源 404。空字段区别于省略，PATCH 至少一个可写字段；撤销采纳用空对象，版主需带原因。

## 1.1 路由补充
20 给出新增 body、列表与错误。/jump/{ref}/continue 是同源原生 POST 表单，返回 303 或站内解释页，不能用任意 URL 复用 Redirect DTO。/reports 新增 giveaway 目标，链接举报按 /outbound/{ref}/report 处理。POST /admin/links 的 If-Match 取规则集合版本，其他新增 If-Match 取对应资源版本。所有批量 codes 限 100 项且仅写。生产报名免费、一人一次和禁止自动跳转是固定限制，后台不可放宽。

评论发表现为 ReplyWrite，兼容不带 participation 的既有请求。活动 fields 必须含 entryPolicy。身份和报名详情见 23。
