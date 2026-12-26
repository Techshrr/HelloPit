import { z } from "zod";
import {
  DecimalIdListSchema,
  DecimalIdSchema,
  EmailInputSchema,
  HexColorSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  ReasonTextSchema,
  SlugSchema,
  TrustedIconSchema,
} from "./common";
import { UserRoleSchema } from "./auth";
import { IntegrationServiceSchema } from "./settings";

/** 审核动作与参数（docs/13）。 */
export const ModerationActionTypeSchema = z.enum([
  "approve",
  "reject",
  "hide",
  "restore",
  "fold",
  "unfold",
  "lock",
  "unlock",
  "pin",
  "unpin",
  "feature",
  "unfeature",
  "move",
]);

export const ModerationActionParamsSchema = z.strictObject({
  targetType: z.enum(["topic", "comment"]).optional(),
  until: IsoDateTimeSchema.optional(),
  categoryId: DecimalIdSchema.optional(),
});

export const AdminModerationQueueQuerySchema = z.strictObject({
  category: SlugSchema.optional(),
  status: z.enum(["pending_review", "open", "reported", "hidden", "folded"]).optional(),
  reason: z.string().trim().max(64).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminModerationActionRequestSchema = z.strictObject({
  action: ModerationActionTypeSchema,
  ids: DecimalIdListSchema.min(1).max(25),
  versions: z.record(DecimalIdSchema, z.number().int().min(0)),
  reason: ReasonTextSchema,
  params: ModerationActionParamsSchema.optional(),
});

export const CaseDecisionSchema = z.enum([
  "confirm",
  "dismiss",
  "uphold",
  "overturn",
]);

export const AdminCaseDecisionRequestSchema = z.strictObject({
  decision: CaseDecisionSchema,
  reason: ReasonTextSchema,
  publicSummary: z.string().trim().max(1000).optional(),
  params: ModerationActionParamsSchema.optional(),
});

export const AdminAppealsQuerySchema = z.strictObject({
  status: z.enum(["submitted", "reviewing", "resolved"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminResolveAppealRequestSchema = z.strictObject({
  decision: z.enum(["uphold", "overturn"]),
  reason: ReasonTextSchema,
});

/** 用户检索与处置（docs/13）。 */
export const AdminUsersSearchRequestSchema = z.strictObject({
  query: z.string().trim().max(254).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminUserActionTypeSchema = z.enum([
  "restrict",
  "unrestrict",
  "ban",
  "unban",
  "revokeSessions",
  "adjustReputation",
]);

export const AdminUserActionParamsSchema = z.strictObject({
  caseId: DecimalIdSchema.optional(),
  until: IsoDateTimeSchema.optional(),
  delta: z.number().int().min(-500).max(500).optional(),
});

export const AdminUserActionRequestSchema = z.strictObject({
  action: AdminUserActionTypeSchema,
  reason: ReasonTextSchema,
  params: AdminUserActionParamsSchema.optional(),
});

/** 原 role 接口仅限非版主全局角色，scopeIds 须为空数组（docs/23）。 */
export const AdminUserRoleRequestSchema = z.strictObject({
  role: z.enum(["user", "admin", "owner"]),
  scopeIds: z.array(DecimalIdSchema).max(0, "全局角色接口不允许传 scopeIds，版主请走 /admin/moderators"),
  reason: ReasonTextSchema,
});

export const AdminUserBadgeRequestSchema = z.strictObject({
  badgeId: DecimalIdSchema,
  enabled: z.boolean(),
  reason: ReasonTextSchema,
});

/** 配置实体 fields（分类、标签、徽章、公告 — 仅准受信图标枚举）。 */
export const AdminCategoryFieldsSchema = z.strictObject({
  slug: SlugSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240),
  icon: TrustedIconSchema,
  color: HexColorSchema,
  position: z.number().int().min(0).max(999),
  isQa: z.boolean(),
  status: z.enum(["active", "archived", "hidden"]),
});

export const AdminTagFieldsSchema = z.strictObject({
  slug: SlugSchema,
  name: z.string().trim().min(1).max(40),
  aliases: z.array(SlugSchema).max(20).optional(),
  status: z.enum(["active", "archived", "hidden"]),
});

export const AdminBadgeFieldsSchema = z.strictObject({
  slug: SlugSchema,
  name: z.string().trim().min(1).max(32),
  icon: TrustedIconSchema,
  color: HexColorSchema,
  priority: z.number().int().min(0).max(999),
});

export const AdminAnnouncementFieldsSchema = z.strictObject({
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().min(1).max(5000),
  startsAt: IsoDateTimeSchema,
  endsAt: IsoDateTimeSchema,
  categoryId: DecimalIdSchema.nullable().optional(),
  status: z.enum(["draft", "published", "withdrawn"]),
});

export const AdminEntityListQuerySchema = z.strictObject({
  status: z.enum(["active", "archived", "hidden", "draft", "published", "withdrawn"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminCreateTagRequestSchema = z.strictObject({
  fields: AdminTagFieldsSchema,
});
export const AdminUpdateTagRequestSchema = z.strictObject({
  fields: AdminTagFieldsSchema.partial().refine((v) => Object.keys(v).length > 0, "至少修改一个字段"),
  reason: ReasonTextSchema,
});

export const AdminCreateCategoryRequestSchema = z.strictObject({
  fields: AdminCategoryFieldsSchema,
});
export const AdminUpdateCategoryRequestSchema = z.strictObject({
  fields: AdminCategoryFieldsSchema.partial().refine((v) => Object.keys(v).length > 0, "至少修改一个字段"),
  reason: ReasonTextSchema,
});

export const AdminCreateBadgeRequestSchema = z.strictObject({
  fields: AdminBadgeFieldsSchema,
});
export const AdminUpdateBadgeRequestSchema = z.strictObject({
  fields: AdminBadgeFieldsSchema.partial().refine((v) => Object.keys(v).length > 0, "至少修改一个字段"),
  reason: ReasonTextSchema,
});

export const AdminCreateAnnouncementRequestSchema = z.strictObject({
  fields: AdminAnnouncementFieldsSchema,
});
export const AdminUpdateAnnouncementRequestSchema = z.strictObject({
  fields: AdminAnnouncementFieldsSchema.partial().refine((v) => Object.keys(v).length > 0, "至少修改一个字段"),
  reason: ReasonTextSchema,
});

export const AdminMergeTagsRequestSchema = z.strictObject({
  sourceId: DecimalIdSchema,
  targetId: DecimalIdSchema,
  preview: z.boolean(),
  reason: ReasonTextSchema,
});

export const AdminMoveCategoryRequestSchema = z.strictObject({
  sourceId: DecimalIdSchema,
  targetId: DecimalIdSchema,
  preview: z.boolean(),
  reason: ReasonTextSchema,
});

/** 邀请与候补 */
export const AdminInvitesQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  status: z.enum(["active", "used", "revoked", "expired"]).optional(),
});

export const AdminCreateInvitesRequestSchema = z.strictObject({
  count: z.number().int().min(1).max(100),
  maxUses: z.number().int().min(1).max(100),
  expiresAt: IsoDateTimeSchema,
  email: EmailInputSchema.optional(),
});

export const AdminInviteTreeQuerySchema = z.strictObject({
  userId: DecimalIdSchema,
  page: PageNumberSchema.optional(),
});

export const AdminWaitlistQuerySchema = z.strictObject({
  status: z.enum(["pending", "verified", "approved", "declined"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminWaitlistDecisionRequestSchema = z.strictObject({
  id: DecimalIdSchema,
  decision: z.enum(["approve", "decline"]),
  reason: ReasonTextSchema,
});

/** 集成、邮件、法律、隐私、审计、任务、升级 */
export const IntegrationServiceParamsSchema = z.strictObject({
  service: IntegrationServiceSchema,
});

export const MailTemplateIdSchema = z.enum([
  "site_claim",
  "verify_email",
  "existing_login",
  "reset_password",
  "provider_hint",
  "setup_password",
  "change_email",
  "change_warning",
  "security_changed",
  "welcome",
  "welcome_seed",
  "invite_sent",
  "waitlist_verify",
  "waitlist_approved",
  "waitlist_declined",
  "notification_reply",
  "notification_mention",
  "notification_accepted",
  "notification_featured",
  "notification_subscribed",
  "digest",
  "moderation_notice",
  "appeal_result",
  "invite_penalty_warning",
  "export_ready",
  "closure",
  "legal_update",
  "system_upgrade_report",
  "smtp_test",
  "level_up",
  "task_ready",
  "giveaway_review",
  "giveaway_cancelled",
  "award_offer",
  "award_reminder",
  "award_delivery",
  "moderator_invite",
  "moderator_scope_changed",
  "topic_request_result",
  "entry_status",
  "topic_permission",
]);

export const AdminMailLogsQuerySchema = z.strictObject({
  status: z
    .enum(["queued", "sending", "accepted", "retry_wait", "failed", "unknown", "suppressed"])
    .optional(),
  page: PageNumberSchema.optional(),
});

export const AdminMailRetryRequestSchema = z.strictObject({
  reason: ReasonTextSchema,
});

export const AdminMailPreviewRequestSchema = z.strictObject({
  template: MailTemplateIdSchema,
});

export const AdminLegalQuerySchema = z.strictObject({
  slug: z
    .enum(["terms", "privacy", "guidelines", "cookies", "disclaimer", "dmca", "about"])
    .optional(),
  locale: z.enum(["zh-CN", "en"]).optional(),
});

export const AdminCreateLegalDraftRequestSchema = z.strictObject({
  slug: z.enum(["terms", "privacy", "guidelines", "cookies", "disclaimer", "dmca", "about"]),
  locale: z.enum(["zh-CN", "en"]),
  body: z.string().trim().min(10).max(100_000),
});

export const AdminPublishLegalRequestSchema = z.strictObject({
  effectiveAt: IsoDateTimeSchema,
  mandatory: z.boolean(),
  reason: ReasonTextSchema,
});

export const AdminPrivacyQuerySchema = z.strictObject({
  status: z.enum(["queued", "processing", "ready", "completed", "cancelled", "failed"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminPrivacyActionRequestSchema = z.strictObject({
  action: z.enum(["assign", "start", "complete", "reject", "cancel"]),
  reason: ReasonTextSchema,
});

export const AdminAuditQuerySchema = z.strictObject({
  target: z.string().trim().max(128).optional(),
  actor: DecimalIdSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const AdminJobsQuerySchema = z.strictObject({
  status: z.enum(["pending", "leased", "done", "retry", "dead"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AdminRetryJobRequestSchema = z.strictObject({
  reason: ReasonTextSchema,
});

export const AdminUpgradeReleaseRequestSchema = z.strictObject({
  releaseId: DecimalIdSchema,
  reason: ReasonTextSchema,
});

export const AdminUpgradeStreamQuerySchema = z.strictObject({
  jobId: DecimalIdSchema,
});

export const AuditLogRowSchema = z.strictObject({
  id: DecimalIdSchema,
  time: IsoDateTimeSchema,
  actorId: DecimalIdSchema.nullable(),
  actorRole: UserRoleSchema.optional(),
  action: z.string().min(1).max(64),
  target: z.string().min(1).max(128),
  result: z.enum(["ok", "denied", "error"]),
  requestId: z.string().min(1).max(64),
  reason: z.string().max(500).nullable().optional(),
});
