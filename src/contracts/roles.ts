import { z } from "zod";
import {
  DecimalIdListSchema,
  DecimalIdSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  ReasonTextSchema,
  SafeLocalPathSchema,
  SlugSchema,
} from "./common";
import { ModeratorPermissionSchema } from "./settings";

/** 主题可执行动作枚举（docs/23）。 */
export const TopicActionSchema = z.enum([
  "edit",
  "append",
  "withdraw",
  "recommend",
  "accept",
  "request",
  "hostGiveaway",
  "review",
  "lock",
  "move",
  "feature",
  "pin",
  "transfer",
  "report",
]);
export type TopicAction = z.infer<typeof TopicActionSchema>;

export const ActionsSchema = z.strictObject({
  isOp: z.boolean(),
  isModerator: z.boolean(),
  recusal: z.boolean(),
  actions: z.array(TopicActionSchema).max(20),
  version: z.number().int().min(0),
});
export type ActionsDto = z.infer<typeof ActionsSchema>;

/** 评论报名参数（POST /topics/{id}/comments 的可选 participation）。 */
export const JoinByReplySchema = z.strictObject({
  giveawayId: DecimalIdSchema,
  rulesRevision: z.number().int().min(1),
  accept: z.literal(true),
  eligible: z.literal(true),
});
export type JoinByReply = z.infer<typeof JoinByReplySchema>;

/** 报名状态枚举（严格对齐 openapi.json Participation.state）。 */
export const ParticipationStateSchema = z.enum([
  "none",
  "pending",
  "entered",
  "withdrawn",
  "ineligible",
  "review",
  "frozen",
  "won",
  "not_selected",
]);

export const ParticipationSchema = z.strictObject({
  state: ParticipationStateSchema,
  ticket: z.string().min(1).max(64).optional(),
  sourceFloor: z.number().int().min(1).optional(),
  sourceUrl: SafeLocalPathSchema.optional(),
  reason: z.string().max(300).optional(),
  canReenter: z.boolean(),
});
export type ParticipationDto = z.infer<typeof ParticipationSchema>;

/** 版主管理 */
export const RespondModerationRequestSchema = z.strictObject({
  accept: z.boolean(),
});

export const AdminModeratorsQuerySchema = z.strictObject({
  categoryId: DecimalIdSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const AssignModeratorRequestSchema = z.strictObject({
  userId: DecimalIdSchema,
  categoryIds: DecimalIdListSchema.min(1).max(50),
  permissions: z.array(ModeratorPermissionSchema).min(1).max(8),
  startsAt: IsoDateTimeSchema,
  endsAt: IsoDateTimeSchema,
  publicNote: z.string().trim().max(200).optional(),
  reason: ReasonTextSchema,
});

export const UpdateModeratorActionSchema = z.enum([
  "reduce",
  "renew",
  "suspend",
  "resume",
  "revoke",
]);

export const UpdateModeratorRequestSchema = z.strictObject({
  action: UpdateModeratorActionSchema,
  permissions: z.array(ModeratorPermissionSchema).min(1).max(8).optional(),
  endsAt: IsoDateTimeSchema.optional(),
  reason: ReasonTextSchema,
});

export const ModeratorWorkbenchQuerySchema = z.strictObject({
  categoryId: DecimalIdSchema.optional(),
  tab: z.enum(["pending", "reports", "requests", "transfers", "mine"]).optional(),
  page: PageNumberSchema.optional(),
});

export const TransferCaseRequestSchema = z.strictObject({
  reason: ReasonTextSchema,
});

export const CaseLocalActionRequestSchema = z
  .strictObject({
    action: z.enum(["warn", "mute", "unmute"]),
    hours: z.union([z.literal(1), z.literal(6), z.literal(24)]).optional(),
    reason: ReasonTextSchema,
  })
  .superRefine((val, ctx) => {
    if (val.action === "mute" && val.hours === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hours"],
        message: "禁言必须指定 hours（1、6 或 24）",
      });
    }
    if (val.action !== "mute" && val.hours !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hours"],
        message: "仅 mute 允许指定 hours",
      });
    }
  });

/** 楼主工具 */
export const CreateTopicUpdateRequestSchema = z.strictObject({
  body: z.string().trim().min(1, "追加说明不能为空").max(1000, "追加说明最多 1000 字"),
});

export const RecommendCommentRequestSchema = z.strictObject({
  commentId: DecimalIdSchema.optional(),
});

export const TopicRequestKindSchema = z.enum([
  "lock",
  "unlock",
  "remove",
  "move",
  "pin",
  "feature",
]);

export const CreateTopicRequestBodySchema = z
  .strictObject({
    kind: TopicRequestKindSchema,
    targetCategoryId: DecimalIdSchema.optional(),
    reason: ReasonTextSchema,
  })
  .superRefine((val, ctx) => {
    if (val.kind === "move" && !val.targetCategoryId) {
      ctx.addIssue({
        code: "custom",
        path: ["targetCategoryId"],
        message: "移区申请必须指定 targetCategoryId",
      });
    }
    if (val.kind !== "move" && val.targetCategoryId) {
      ctx.addIssue({
        code: "custom",
        path: ["targetCategoryId"],
        message: "仅 move 申请允许指定 targetCategoryId",
      });
    }
  });

export const AccountTopicRequestsQuerySchema = z.strictObject({
  status: z.enum(["submitted", "accepted", "rejected", "withdrawn"]).optional(),
  page: PageNumberSchema.optional(),
});

export const ResolveTopicRequestBodySchema = z.strictObject({
  decision: z.enum(["accept", "reject"]),
  reason: ReasonTextSchema,
});

/** 评论报名附加接口 */
export const TopicPermissionRespondRequestSchema = z.strictObject({
  rulesRevision: z.number().int().min(1),
  accept: z.boolean(),
});

export const ReviewGiveawayEntryRequestSchema = z.strictObject({
  caseId: DecimalIdSchema,
  decision: z.enum(["reinstate", "exclude"]),
  reason: ReasonTextSchema,
});

export const PublicModeratorRowSchema = z.strictObject({
  userId: DecimalIdSchema,
  username: z.string().min(3).max(24),
  displayName: z.string().min(1).max(40),
  avatarUrl: SafeLocalPathSchema.nullable().optional(),
  categorySlug: SlugSchema.optional(),
  publicNote: z.string().max(200).nullable().optional(),
  startsAt: IsoDateTimeSchema,
  endsAt: IsoDateTimeSchema,
});
