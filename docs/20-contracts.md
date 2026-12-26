# 20 · 新模块契约与边界
以下约定补充 02、12、13。HTTP 字段采用 camelCase，PG 字段为 snake_case。所有写入沿用 Origin、CSRF、限流、角色、目标范围、审计和业务幂等。member 仅操作本人；后台 A 对应管理员，O 对应所有者，R 要近期认证。规则、库存、审核、冲正、重试和履约变更另验近期二步。表单继续访问独立按 19 处理。

## 关系与约束
- model.def 的 :date 为 PG date，站点当地自然日。XP 及规则变更以不可变 revision 为准，表内 version 是乐观锁，不得混用。growth_accounts 每用户一行，xp 内部允许负调整余额，展示和判级取 max(0,xp)。升级或降级读取同版 level_rules；level_rules(revision,min_xp) 唯一，编号连续。xp_entries.source_key 内含奖励或逆操作类型，unique(user_id,source_key)，纠正行引用直接前序而非覆盖。按 (user_id,day,created_at,id) 查询。调整写负数必须有可追踪原因，不允许后台直接编辑用户数字。
- checkins.kind=actual/repair，日历日期与 action_month 分离，索引 (user_id,action_month,kind)。同一用户签到和补签均锁同一 growth_accounts，串行查配额。task_definitions 的 (slug,revision) 唯一，同一 slug 最多一个当前版本。task_instances 唯一(user_id,task_key,period)，跨版本不重领。progress_events 以实例和外部事件唯一，领取在同事务写经验、徽章来源与 outbox。badge_sources 记录每项来源，最后一个有效来源撤回后才移除显示。rank_rows 索引 (board,period,start_day,revision,score DESC,reached_at,user_id)，榜单整版切换。隐私开关独立，在读取时过滤。
- giveaways 版本锁和 rules_snapshot 固定，entries 限每场每用户一行、ticket 唯一。draws 每场唯一。draw_order 同一场中 entry 和 position 分别唯一，复合外键确保参与记录归本场。prize_units 按 (giveaway_id,ordinal) 唯一，digital_digest 非空时全站唯一；awards 对 (giveaway_id,entry_id) 唯一，一人不得出现在多轮。每份 unit 的 offered/claimed/delivered 合计最多一行，用部分唯一索引。关联活动 ID 一致性由复合外键保证。仅可按既有顺序推进，draw_order 和开奖日志应用角色只增不改。领取锁顺序 activity → unit → award → user。按 (state,draw_at) 和 (status,expires_at) 扫描。加密库存与履约资料与 SMTP 分密钥用途，后台普通响应只显示状态、数量和最后处理时间。
- outbound_links.ref 为随机引用，sealed_url 加密存储，来源版本变更即失效；临时引用到期清除。bound challenge 复用 auth_challenges(kind=outbound_confirm)，禁用户输入目标二次覆盖。domain_rules 按 (host_ascii,include_subdomains,revision) 唯一，当前有效版按最大已发布修订。相同主机范围只保留一个当前版本。链接投诉 targetType=outbound，活动投诉 targetType=giveaway。删除来源时关闭可见性，不让举报和申诉页重建原目标。link_totals 只保留 day、decision 与汇总，不保存成员维度。
 
## 请求字段
|资源|字段约束|
|---|---|
|资料和偏好|PATCH /account/profile 另允许 signature 0–80、pinnedTopicIds 最多 5 个本人公开主题、frame 为系统图标键。公开 Profile 增 growth 展示对象。PUT /growth/visibility 使用 showLevel 与 joinRanking，前者为 false 强制后者 false|
|成长配置|fields.levels 为完整连续表，fields.events 为事件积分与上限，fields.repair 为开关和周期配额。mode=preview/publish/revert。管理员调整 quantity 是非零有符号整数，caseId 必填|
|任务|fields 仅 slug/title/type/event/target/xp/badgeSlug/startsAt/endsAt/enabled，target=1–365，xp=0–100，type 取 once/day/lifetime。只许 17 的 6 个事件条件，不能定义可执行表达式|
|榜单|board、period 取 17 中枚举。公开行只给 rank、score、displayName、公开头像、profileUrl、level。关闭的榜返回 404。个人数据单独 no-store。重建请求返回 Job|
|活动提交|fields 仅 title 5–100、description 10–10000、topicId、startsAt、closesAt、drawAt、limit、minimum、eligibility、prizes、contact、rulesText、entryPolicy（见 22、23）。eligibility 仅 minLevel、minAccountDays、regions、ageNotice；不能指定具体账号。prizes 为有序数组，每项含 kind=badge/code/physical、label、quantity、说明、可选 badgeSlug。数字码独立入库不经 fields|
|审核及履约|decision=approve/return/pause/resume/cancel。retry 只重试已到期且尚无成功记录的作业。claim.address 仅实物场景允许，字段 recipient、phone、region、postalCode、addressLine 按实际配送地区最少收集。发货 payload 仅 carrier/tracking；普通读接口不含地址。履约查看返回 masked 字段以外的必要数据时要单独记审计|
|外链|POST /api/outbound/inspect 仅后台模拟。公开页由 RSC 调 service。reason 枚举 phishing/download/spam/false_positive。后台规则 host 为纯主机名。domainPolicy.action 为 deny/warn/confirm。历史域名配置不可并行写入|
 
## 事件与重试
content.matured、vote.matured、answer.matured、reward.reversed、checkin.recorded、task.completed、level.changed、giveaway.approved、giveaway.frozen、giveaway.drawn、award.offered、award.expiring、award.claimed、award.delivered、link.reported、domain.policy.changed。业务变更与 outbox 同事务。按已提交业务键去重，不依赖 worker 正好执行一次。投影延迟时 UI 读自身事务结果，展示「榜单更新于…」。禁用开关只停新参与，不得取消既有奖品责任。
 
## 新增错误与返回示例
- 403 ACCOUNT_RESTRICTED、LEVEL_REQUIRED、ENTRY_INELIGIBLE、OUTBOUND_BLOCKED；404 SOURCE_UNAVAILABLE；409 TASK_NOT_READY、REPAIR_QUOTA_USED、ENTRY_FULL、RULES_CHANGED、DRAW_ALREADY_COMMITTED、AWARD_EXPIRED、POLICY_CHANGED；410 LINK_EXPIRED；422 DAY_OUT_OF_RANGE；503 POLICY_UNAVAILABLE。重复签到和已领任务返回已有结果，不重复写账。
- 签到成功 data 为 `{"day":"2026-12-26","already":false,"kind":"actual","xp":15,"streak":7,"actualStreak":7,"totalActual":21,"level":3}`。其中 xp 是本次实发 5+10。补签 POST `{"day":"2026-12-24","confirm":true}`。
- 报名 POST `{"rulesRevision":2,"accept":true,"eligible":true}` 返回 `{"ticket":"T-EXAMPLE","state":"entered","enteredAt":"2026-12-26T01:00:00Z"}`。公开结果只给部分票号。前端不得发送中奖人、名次、奖励额、开奖时间或活动归属人来影响开奖。

## 表单与路由落点
- src/app/(exit)/jump/page.tsx 解析旧 to 参数，通过服务层生成临时引用后在本站展示提示。src/app/(exit)/jump/[ref]/page.tsx 为来源复核与确认页。src/app/(exit)/jump/[ref]/continue/route.ts 只收 POST application/x-www-form-urlencoded，字段 csrf、challenge、acknowledged（仅警告场景必须等于 1）。确认失败刷新令牌并保留返回入口，绝不把正文里的外部 URL 当重定向参数。/api/outbound/{ref}/report 的 JSON 和表单助手共用案件服务。所有内容生产者都从同一个 helper 获取确认地址。
- 混合模式 /giveaways 和 /account/giveaways/{id} 分别返回公开投影和本人记录。库存只能在本人可编辑的草稿上传，新码批次幂等。审核失败要处理废弃库存，不能把同一码分配两次。开奖前冻结名单存 giveaways 的关联记录 giveaway_entries，冻结后 state 与 eligible 由事务保护。抽取无权修改资格。完整领取地址需按实际 awardId 请求，入口的活动 ID 不得直接当 awardId 用。
- 公开 Profile.growth 仅允许 level、levelName、frame 和已批准的签名与精选，隐藏后去等级与框。任务列表每行有 id、slug、title、target、progress、reward、expiresAt、state、action。月历行有 day、kind、canRepair、reason。Giveaway.prizes 禁止包含密文、兑换码与库存内部键。公开的结果仅有 maskedTicket、label、round、status 与日期。域名规则模拟响应不得带原始 URL。发放时 title、label 和 contact 都应按文本转义。
- 新业务枚举值在实现时补入 Zod 与共享 OpenAPI，不能信任对象形状。X-Idempotency-Key 不作为别名，沿用 Idempotency-Key。对领取、报名、签到等重复动作，以业务唯一性为最终防线。
