import type { ReservedConsumerGroup } from "./types";

export interface EventMapping {
  /** 事件 kind（与 outbox.kind 一一对应） */
  kind: string;
  /** 全仓真实生产者位置（模块或契约预留说明） */
  producers: readonly string[];
  /** 事件语义分类 */
  eventType:
    | "mail"
    | "content"
    | "growth"
    | "checkin"
    | "giveaway"
    | "privacy"
    | "moderation"
    | "outbound"
    | "platform";
  /** 订阅该事件的真实消费者分组列表（非审计白名单事件必须 >= 1） */
  consumers: readonly ReservedConsumerGroup[];
  /** 数据库或外部系统副作用说明 */
  sideEffects: string;
  /** 重试策略 */
  retryPolicy: string;
  /** 幂等策略 */
  idempotencyStrategy: string;
  /** 死信处理策略 */
  deadLetterPolicy: string;
  /** 是否属于明确声明的只读审计白名单（仅当 consumers 为空且确需跳过时才允许 true） */
  auditOnly?: boolean;
}

/**
 * 明确声明的只读审计白名单（当前为空：所有事件均须有真实消费者处理，杜绝静默标 done）。
 */
export const AUDIT_ONLY_EVENT_ALLOWLIST: ReadonlySet<string> = new Set<string>([]);

const DEFAULT_RETRY = "exponential_backoff(base=10s,max=3600s,maxAttempts=6,jitter=±25%)";
const DEFAULT_DLQ = "outbox.state='dead' + outbox.dead_letter error log + admin manual replay";

/**
 * 全仓 outbox 事件结构化映射表。
 * 覆盖全仓所有 `INSERT INTO "outbox"` 实发事件（36 种）及契约预留生命周期事件（16 种）。
 */
export const OUTBOX_EVENT_MAP: Readonly<Record<string, EventMapping>> = {
  // ── 邮件与账号生命周期（mail） ────────────────────────────────────────────
  "mail.requested": {
    kind: "mail.requested",
    producers: ["src/modules/admin/mail-admin.ts"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "调用 processMailJob 经 SMTP 投递邮件，更新 mail_jobs/mail_logs 并清除加密载荷",
    retryPolicy: "mail_jobs 阶梯退避 1/5/30/120m；outbox 缺少 mailJobId 时退避至死信",
    idempotencyStrategy: "mail_jobs.event_key 唯一 + 原子状态领取(queued/retry_wait->sending) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "mail.welcome": {
    kind: "mail.welcome",
    producers: ["src/modules/identity/registration.ts"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "按 eventKey 定位并驱动 mail_jobs 欢迎邮件真实投递",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "mail_jobs.event_key 唯一 + deliveries(event_id, consumer)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "mail.welcome_seed": {
    kind: "mail.welcome_seed",
    producers: ["src/modules/identity/registration.ts"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "按 eventKey 定位并驱动 mail_jobs 种子用户欢迎邮件真实投递",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "mail_jobs.event_key 唯一 + deliveries(event_id, consumer)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "user.created": {
    kind: "user.created",
    producers: ["contract:identity"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "如有对应 mail_jobs 则投递；否则幂等写入新账号欢迎站内通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "mail_jobs.event_key 或 notifications(recipient_id, event_key)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "identity.changed": {
    kind: "identity.changed",
    producers: ["contract:identity"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "如有对应 mail_jobs 则投递；否则幂等写入身份变更安全提醒站内通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "mail_jobs.event_key 或 notifications(recipient_id, event_key)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "password.changed": {
    kind: "password.changed",
    producers: ["contract:identity"],
    eventType: "mail",
    consumers: ["mail"],
    sideEffects: "如有对应 mail_jobs 则投递；否则幂等写入密码变更安全提醒站内通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "mail_jobs.event_key 或 notifications(recipient_id, event_key)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "settings.published": {
    kind: "settings.published",
    producers: ["src/modules/site/service.ts"],
    eventType: "platform",
    consumers: ["mail"],
    sideEffects: "刷新 Worker 进程内站点运行态配置缓存（SMTP/特性开关/邮件变量）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "deliveries(event_id, consumer) + 幂等缓存刷新",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 内容与搜索投影（search） ─────────────────────────────────────────────
  "topic.published": {
    kind: "topic.published",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后同步至 Meilisearch（非公开则删除）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.updated": {
    kind: "topic.updated",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后更新 Meilisearch 文档（若转非公开则删除）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.updated_append": {
    kind: "topic.updated_append",
    producers: ["src/modules/topic-roles/service.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后更新主题索引时间戳与内容",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.removed": {
    kind: "topic.removed",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 复核主题非公开状态并从 Meilisearch 删除文档",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch deleteDocument 幂等 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.answer_accepted": {
    kind: "topic.answer_accepted",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "同步主题索引状态并幂等通知被采纳回答作者",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch upsert + notifications(recipient_id, event_key)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.acceptance_cleared": {
    kind: "topic.acceptance_cleared",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后同步主题索引状态",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.recommended_changed": {
    kind: "topic.recommended_changed",
    producers: ["src/modules/topic-roles/service.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后同步主题索引状态",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.revision_submitted": {
    kind: "topic.revision_submitted",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "向版块在任版主/管理员写入主题修订待审站内通知，并核验当前公开版本索引",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.pending_review": {
    kind: "topic.pending_review",
    producers: ["src/modules/community/topics.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "向版块在任版主/管理员写入新主题待审站内通知（绝不将未审内容泄露至搜索索引）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "comment.published": {
    kind: "comment.published",
    producers: ["src/modules/community/comments.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回查评论所属 topic_id，核验 PublicTopic 后刷新主题索引",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "comment.withdrawn": {
    kind: "comment.withdrawn",
    producers: ["src/modules/community/comments.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回查评论所属 topic_id，核验 PublicTopic 后刷新主题索引",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "comment.pending_review": {
    kind: "comment.pending_review",
    producers: ["src/modules/community/comments.ts"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "向版块在任版主/管理员写入评论待审站内通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "content.changed": {
    kind: "content.changed",
    producers: ["contract:moderation"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 核验 PublicTopic 后同步或删除 Meilisearch 文档",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch primaryKey=id 幂等覆盖/删除 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "content.removed": {
    kind: "content.removed",
    producers: ["contract:moderation"],
    eventType: "content",
    consumers: ["search"],
    sideEffects: "回 PG 复核状态后从 Meilisearch 删除非公开主题文档",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "Meilisearch deleteDocument 幂等 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 成长与打赏（growth） ─────────────────────────────────────────────────
  "content.matured": {
    kind: "content.matured",
    producers: ["contract:growth"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "按 sourceKey 幂等结算内容成熟 XP（不重复加分，受 40 XP 日上限保护）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "xp_entries(user_id, source_key) 唯一 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "vote.matured": {
    kind: "vote.matured",
    producers: ["contract:growth"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "按 sourceKey 幂等结算点赞成熟 XP（不重复加分，受 40 XP 日上限保护）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "xp_entries(user_id, source_key) 唯一 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "answer.matured": {
    kind: "answer.matured",
    producers: ["contract:growth"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "按 sourceKey 幂等结算采纳回答成熟 XP（不重复加分，受 40 XP 日上限保护）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "xp_entries(user_id, source_key) 唯一 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "reward.reversed": {
    kind: "reward.reversed",
    producers: ["src/modules/growth/service.ts"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "写入冲正站内通知（不重复扣减 XP，原账本已同步冲正）并按需刷新等级榜",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "task.completed": {
    kind: "task.completed",
    producers: ["src/modules/tasks/service.ts"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "写入任务奖励确认站内通知（不重复加 XP，领取事务已同步发放）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "level.changed": {
    kind: "level.changed",
    producers: ["src/modules/growth/service.ts"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "写入等级变更站内通知（升级时按偏好幂等入队 level_up 邮件），并刷新等级榜",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + mail_jobs.event_key + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "growth.rules.published": {
    kind: "growth.rules.published",
    producers: ["src/modules/admin/growth-admin.ts"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "重建 level/all 排行榜快照以对齐最新等级规则",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "rebuildRankingSnapshot 原子 revision 切换 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "award.tipped": {
    kind: "award.tipped",
    producers: ["src/modules/wallet/service.ts"],
    eventType: "growth",
    consumers: ["growth"],
    sideEffects: "幂等写入被打赏者站内通知（不重复变动钱包余额）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 签到（checkin） ───────────────────────────────────────────────────────
  "checkin.recorded": {
    kind: "checkin.recorded",
    producers: ["src/modules/checkins/service.ts"],
    eventType: "checkin",
    consumers: ["checkin"],
    sideEffects: "核验连签天数，命中里程碑（7/14/30/60/100/365）时写入站内祝贺通知（不重复加 XP）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 抽奖与发奖（giveaway） ───────────────────────────────────────────────
  "giveaway.topic_permission_requested": {
    kind: "giveaway.topic_permission_requested",
    producers: ["src/modules/giveaways/service.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知主题楼主处理抽奖挂载权限申请",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.topic_permission_responded": {
    kind: "giveaway.topic_permission_responded",
    producers: ["src/modules/giveaways/service.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人楼主已答复挂载权限申请",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.submitted": {
    kind: "giveaway.submitted",
    producers: ["src/modules/giveaways/service.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知在任管理员审核新提交抽奖活动",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.approve": {
    kind: "giveaway.approve",
    producers: ["src/modules/giveaway-ops/review.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动已通过审核",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.approved": {
    kind: "giveaway.approved",
    producers: ["contract:giveaway"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动已通过审核",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.return": {
    kind: "giveaway.return",
    producers: ["src/modules/giveaway-ops/review.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动被退回修改",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.pause": {
    kind: "giveaway.pause",
    producers: ["src/modules/giveaway-ops/review.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动已暂停",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.resume": {
    kind: "giveaway.resume",
    producers: ["src/modules/giveaway-ops/review.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动已恢复",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.cancel": {
    kind: "giveaway.cancel",
    producers: ["src/modules/giveaway-ops/review.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人活动已取消",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.entered": {
    kind: "giveaway.entered",
    producers: [
      "src/modules/giveaways/participation.ts",
      "src/modules/giveaways/comment-entry-hook.ts",
    ],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "核验参与记录并幂等写入参与者报名成功站内通知（不重复发票号）",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.frozen": {
    kind: "giveaway.frozen",
    producers: ["contract:giveaway"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知活动主办人截止快照已冻结等待开奖",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "giveaway.drawn": {
    kind: "giveaway.drawn",
    producers: ["src/modules/giveaway-ops/draw.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "为全部 offered 中奖者幂等写站内通知并按偏好入队 award_offer 邮件；无人中奖则通知主办人",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + mail_jobs.event_key + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "award.offered": {
    kind: "award.offered",
    producers: ["contract:giveaway"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "为指定 award 中奖者幂等写站内通知并按偏好入队 award_offer 邮件",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + mail_jobs.event_key + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "award.expiring": {
    kind: "award.expiring",
    producers: ["contract:giveaway"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "调用 sendClaimReminders 幂等发送即将过期催领通知与邮件",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + mail_jobs.event_key + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "award.claimed": {
    kind: "award.claimed",
    producers: ["src/modules/giveaway-ops/fulfilment.ts"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "实物奖品幂等通知活动主办人待发货履约；数字码记录领取通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "award.delivered": {
    kind: "award.delivered",
    producers: ["contract:giveaway"],
    eventType: "giveaway",
    consumers: ["giveaway"],
    sideEffects: "幂等通知中奖者奖品已交付",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 隐私导出与擦除（privacy） ────────────────────────────────────────────
  "privacy.requested": {
    kind: "privacy.requested",
    producers: ["contract:privacy"],
    eventType: "privacy",
    consumers: ["privacy"],
    sideEffects: "export 工单立即执行加密导出；到期 delete 工单执行匿名化与擦除",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "privacy_jobs 状态机原子转换 + erasure_receipts.subject_hash 唯一",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "privacy.erased": {
    kind: "privacy.erased",
    producers: ["contract:privacy"],
    eventType: "privacy",
    consumers: ["privacy"],
    sideEffects: "核验 erasure_receipts 墓碑并清理可能残留的会话与未读通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "幂等 DELETE + erasure_receipts 唯一校验",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 外链、治理协作与运维清理（cleanup） ──────────────────────────────────
  "link.reported": {
    kind: "link.reported",
    producers: ["src/modules/outbound/service.ts"],
    eventType: "outbound",
    consumers: ["cleanup"],
    sideEffects: "幂等通知在任管理员有新的外链举报案件待处理",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "domain.policy.changed": {
    kind: "domain.policy.changed",
    producers: ["src/modules/outbound/rules.ts"],
    eventType: "outbound",
    consumers: ["cleanup"],
    sideEffects: "对 block/deny 策略清理受影响域名的过期/临时外链引用并通知在任管理员",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + 幂等 DELETE/UPDATE + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "case.transferred": {
    kind: "case.transferred",
    producers: ["src/modules/moderation/cases.ts"],
    eventType: "moderation",
    consumers: ["cleanup"],
    sideEffects: "幂等通知目标版块在任版主/管理员接手转交案件",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "topic.request_submitted": {
    kind: "topic.request_submitted",
    producers: ["src/modules/topic-roles/service.ts"],
    eventType: "moderation",
    consumers: ["cleanup"],
    sideEffects: "幂等通知目标版块在任版主/管理员处理作者维护请求",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "release.finished": {
    kind: "release.finished",
    producers: ["contract:releases"],
    eventType: "platform",
    consumers: ["cleanup"],
    sideEffects: "通知在任管理员发布已完成并顺带清理过期临时会话/幂等键",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + 幂等过期清理 + deliveries",
    deadLetterPolicy: DEFAULT_DLQ,
  },

  // ── 互动作品安全扫描与版本发布（work_media） ─────────────────────────────
  "work_media.scan": {
    kind: "work_media.scan",
    producers: ["src/modules/works/service.ts"],
    eventType: "platform",
    consumers: ["work_media"],
    sideEffects: "调用 ClamdScannerAdapter 扫描原件 -> Sharp 去 EXIF 重编码派生副本 -> 二次扫描 -> 入待审或标记失败分类",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "work_media_assets 状态机校验 + digest 查重 + deliveries(event_id, consumer)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
  "work.version_published": {
    kind: "work.version_published",
    producers: ["src/modules/works/versions.ts"],
    eventType: "content",
    consumers: ["work_media"],
    sideEffects: "同步关联主题搜索索引并向被回应建议者发送不含原始体验输入的合并幂等站内通知",
    retryPolicy: DEFAULT_RETRY,
    idempotencyStrategy: "notifications(recipient_id, event_key) + deliveries(event_id, consumer)",
    deadLetterPolicy: DEFAULT_DLQ,
  },
};

export function getEventMapping(kind: string): EventMapping | undefined {
  return OUTBOX_EVENT_MAP[kind];
}

export function getEventKindsForConsumer(group: ReservedConsumerGroup): string[] {
  return Object.values(OUTBOX_EVENT_MAP)
    .filter((m) => m.consumers.includes(group))
    .map((m) => m.kind);
}
