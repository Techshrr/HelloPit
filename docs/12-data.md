# 12 · PostgreSQL 数据字典实施说明
contracts/model.def 是逻辑定义，data-dictionary.csv 展开逐字段类型与外键。每表默认 id bigint generated always as identity 主键、created_at/updated_at timestamptz、version bigint 默认 1。普通文本为 text，:i integer、:n bigint、:t timestamptz、:j jsonb、:b boolean、:d numeric(16,2)，? 可空，! 唯一，@ 表外键，竖线后为空格分隔的联合唯一组。除显式可空外 NOT NULL。Drizzle 迁移由 M1 生成并在真实 PG 验证，此文件不作为执行 SQL。
 
## 必需 CHECK、唯一性与删除
1. 用户 role=user/moderator/admin/owner，status=active/restricted/banned/closing/erased。删除以代理匿名主体或不可逆随机墓碑代替必填唯一列，禁留原邮箱摘要作为公开身份。地址与名称唯一以规范化值为准。角色变化同事务 epoch+1。provider=google/github。token 按 purpose 分离，过期、已用均拒绝。
2. topics/status 与 comments/status 见 05。增加 comments(topic_id,id) 唯一键，(topic_id,parent_id) 复合外键同帖；topics(id,accepted_id) 引用 comments(topic_id,id)，循环引用第二次 ALTER 并可延迟。floor 正数且首次公开必须有值，分配后不可改。revisions 两目标恰一非空。标签 ≤3 在锁主题后校验并加约束触发器。收藏、投票、报告等多态目标种类用枚举、写入触发器核验实体、软删防孤儿。仅关联表可级联删除，业务、案件与账本 RESTRICT。
3. 邀请 0≤used_count≤max_uses，creator 和受邀者不同，redemptions 每人唯一。一次仅一个有效候补，拒绝再次申请前核时并更新同一行。设置按 key 部分唯一 state=published；同一 slug+locale 仅一份当前正文，重大变更锁版本重读。索引有效未决案件 (kind,resource_id) 部分唯一，复议一次。任务状态机拒绝任意跳转。
4. 钱包成员 user_id 非空唯一，系统发行钱包单行部分唯一，仅系统允许负数，普通 0≤frozen≤balance。amount>0，双方不同，打赏 (from_id,kind,resource_id) 部分唯一，冲正 reverses_id 部分唯一。延迟约束触发器确保每笔恰两条分录且和为 0。审计、原始分录、同意记录不可由应用角色更新删除。定时清理使用单独受限角色并记清理批次。
 
## 索引与迁移验证
以实际执行计划为准。所有高频外键建索引。topics(status, last_bump_at DESC,id DESC)、(category_id,status,published_at DESC,id DESC)、(author_id,created_at DESC)，topic_tags(tag_id,topic_id)，comments(topic_id,hot_score DESC,floor) WHERE status='published' AND NOT collapsed，sessions(user_id,revoked_at)，notifications(recipient_id,read_at,created_at DESC)，cases(status,priority,created_at)，audit(target,created_at)，mail_jobs(status,next_at)，outbox(state,next_at)，到期表 expires_at，公开标题与检索摘要使用 gin_trgm_ops。访问量按主题与当天轮换的访客摘要去重，短期 Redis 集合，异步聚合，丢失不影响结算。
 
迁移顺序为站点/用户骨架 → 分类/内容 → 身份与资产 → 关系和循环外键 → 队列与治理 → 索引、角色及种子。只在空库测试 db:push，正式发布只跑审阅过的版本迁移。新增可空、分批回填、校验和切读、下个兼容窗口再移除旧列。运行角色不能 DDL，迁移角色无长期 Web 凭据。种子重复两次无重复行，禁覆盖已有法律、密钥、站名或管理员。需验证从空库与上一版迁移、锁等待、并发唯一冲突、快照恢复和计数重算。

## 1.1 增补
:date 表示当地日历日 date。初次迁移同时建 20 中的新增关系与唯一约束。角色派生徽章与多来源荣誉分开，后台禁止破坏奖励账本、票号与抽取顺序。

角色、楼主推荐、抽奖意图与快照表见 23，必须加入初次迁移，应用层与数据库分别验证关联一致性。
