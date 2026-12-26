# 23 · 角色与评论报名实现约定
21、22 的规则优先。contracts/openapi.json 中的路径以 /api 开头解析。示例为字段片段，按 13 的 JSON 信封返回。GET 公共正文仅展示公开作者标记，不共享当前账号的管理动作、参抽状态或私有票号。读取我的动作和参与记录均 private, no-store。

## 请求示例
创建活动的 fields 新增 entryPolicy。更新草稿 PATCH 仍提交完整 fields 与 If-Match，禁止部分字段残留。button 模式仅保留 mode、allowOp、resultVisibility。评论类要求 topicId。若活动允许楼主参加，后端还要验证官方、楼主已授权、楼主不属于受限角色。公开楼号必须在公布前选择 public_floor 并明确告知，默认 masked。
 
```json
{"mode":"phrase","phrase":"祝社区越来越好","allowOp":false,"resultVisibility":"public_floor"}
```
```json
{"mode":"keyword","keywords":["开源","分享"],"match":"any","minChars":5,"allowOp":false,"resultVisibility":"masked"}
```
```json
{"mode":"comment","minChars":5,"allowOp":false,"resultVisibility":"masked"}
```

POST /api/topics/42/comments 复用原写入与草稿事务，携带 CSRF 和幂等键。未传 participation 只发普通评论。明确报名时使用下列结构：
```json
{"body":"祝社区越来越好","aiAssisted":false,"participation":{"giveawayId":"81","rulesRevision":3,"accept":true,"eligible":true}}
```
```json
{"ok":true,"data":{"id":"1788","version":1,"status":"published","floor":128,"location":"/t/42?page=5#floor-128","participation":{"state":"entered","sourceFloor":128,"sourceUrl":"/t/42?page=5#floor-128","ticket":"DEMO-71","canReenter":false}}}
```

待审时 status=pending_review、participation.state=pending，不得返回楼号或票号。普通模式 /enter 仅处理 button。DELETE /giveaways/{id}/enter 适用于所有模式，撤销报名并取消所有待审意图。GET /giveaways/{id}/participation 返回本人的报名信息，其他用户即使持原帖 ID 也不能查其票号。再次报名必须主动新提交。临时状态字段 review 与活动 paused 分离。
 
## 授权与异常
- GET /topics/{id}/actions 的 actions 仅返回可执行枚举 edit、append、withdraw、recommend、accept、request、hostGiveaway、review、lock、move、feature、pin、transfer、report。作者标记从 topics.author_id 派生，回复用 comments.author_id 与主题作者比较。签名、昵称、当前登录者角色与身份展示分离。
- PUT /topics/{id}/recommend 传 commentId，清除传空对象，需 If-Match。POST /topics/{id}/requests 的 kind 为 lock/unlock/remove/move/pin/feature，只有 move 要求 targetCategoryId。审批 decision=accept/reject，服务端再次核原动作权限。owner 的授予操作只走 /admin/moderators。PATCH action=reduce/renew/suspend/resume/revoke，新增权限通过一次新邀请。原 role 接口仅限非版主全局角色，scopeIds 只能为空数组。版主邀请期内允许候选人使用普通成员会话接受，接受与角色变更后重新登录。local-action 的目标用户和分类由案件推导，action=warn/mute/unmute，不接受前端传来的跨区用户。
- 403 SCOPE_DENIED / RECUSAL_REQUIRED / OP_NOT_ALLOWED；409 SCOPE_EXPIRED / RULES_CHANGED / ENTRY_METHOD_MISMATCH / ENTRY_CLOSED / ENTRY_FULL / TOPIC_ACTIVITY_CONFLICT；422 PHRASE_MISMATCH / KEYWORD_MISSING / REPLY_TOO_SHORT。错误应给出保留草稿、仅回复、申请复核或移交的具体入口。无权目标按 404，不泄漏敏感对象。
 
## 持久化与后台任务
1. moderator_scopes 对 (user_id,category_id) 唯一，重聘时先归档历史。任命历史不可改，续期邀请和扩权待接受的变更放在独立 auth_challenges(kind=scope_change)，不提前提升当前授权。到期、撤销和暂停均更新 auth_epoch，守卫按请求时间校验，全局角色不得覆盖分类授权。用户 role=moderator 为展示缓存，真实权限来自生效任期。需联合索引 (category_id,state,ends_at)。restrictions.category_id 空值仅全站管理员授权的处置可写。
2. topics 的 (id,recommended_id) 复合外键引用 comments(topic_id,id)。topic_requests 建 (topic_id,kind) WHERE status='submitted' 部分唯一；topic_updates 与所有用户正文共用审核和外链解析服务。权限变更、移交、推荐、追加和申请均写审计。给予楼主身份和发起人身份都不能靠 user_badges。
3. giveaways.entry_mode 枚举与 rules_snapshot.entryPolicy 须一致；allow_op 和 result_visibility 同事务衍生。评论模式必须非空 topic_id，活跃状态按 22 加部分唯一。topic_permissions 限已授权相同主题、同一作者、同一规则版本，旧请求不能跨版本使用。entry_intents、giveaway_entries 通过组合外键或约束触发器保证评论作者、用户、活动与主题一致。source_comment_id 在按钮模式为 NULL，评论有效报名时必填。首次公开记录 accepted_at 和 eligible_at，资格每次变化写 entry_events，按 (giveaway_id,user_id,occurred_at,id) 索引。截止任务先完成所有早于截止的已提交事件核对，按发生时间和事务序号还原。
4. giveaway_snapshots 一个活动只有一个待抽有效版本，候选快照只增不改。draws.snapshot_id 指向同活动生效快照。按 18 唯一开奖，draw_order 仅从该快照候选中取。只在开奖前有复核结论时允许新快照。/admin/giveaways/{id}/review-entry 要求有未决 caseId、非利益相关管理员、近期二步、decision=reinstate/exclude 与书面依据，只能基于案件事实，不提供直接改名单或传入赢家的接口。
5. 身份变更、追加通过、楼主申请结果、关联授权、待审转入池或失效、复议改判走 outbox。对领取和报名业务唯一键独立去重。邮件偏好与账户状态在实际发送前复核。日常对账检查活动模式、候选成员、票号、楼层版本和抽取记录。存在不一致先暂停对应活动。
