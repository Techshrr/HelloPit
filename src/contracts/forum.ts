import { z } from "zod";
import {
  DecimalIdListSchema,
  DecimalIdSchema,
  HexColorSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  SafeLocalPathSchema,
  SlugSchema,
  TrustedIconSchema,
  UsernameSchema,
} from "./common";
import { CommentExperienceSchema, TopicWorkDraftInputSchema, TopicWorkDraftPartialSchema } from "./works";
import { ParticipationSchema, JoinByReplySchema } from "./roles";

export const ContentStatusSchema = z.enum([
  "draft",
  "pending_review",
  "published",
  "rejected",
  "hidden",
  "folded",
  "withdrawn",
  "deleted",
]);

export const TopicSortSchema = z.enum(["active", "latest", "hot", "featured"]);
export const OnlyOpSchema = z.coerce.number().int().min(0).max(1);

export const ReactionTargetTypeSchema = z.enum(["topic", "comment"]);
export const ReactionValueSchema = z.enum(["like", "dislike", "none"]);

export const ReportTargetTypeSchema = z.enum([
  "topic",
  "comment",
  "user",
  "giveaway",
  "work_version",
]);
export const ReportReasonSchema = z.enum([
  "spam",
  "harassment",
  "sensitive",
  "copyright",
  "off_topic",
  "cheating",
  "other",
]);

/** 编辑器遥测信号（docs/13）。 */
export const EditorSignalsSchema = z.strictObject({
  readToken: z.string().min(8).max(256).optional(),
  pasteRatio: z.number().min(0).max(1).optional(),
  editCount: z.number().int().min(0).max(1000).optional(),
});
export type EditorSignals = z.infer<typeof EditorSignalsSchema>;

/** 草稿内容（docs/13：baseVersion=0 为新增；R5.1 增 publishMode/workDraft 持久化）。 */
export const DraftContentSchema = z.strictObject({
  title: z.string().max(160).optional(),
  body: z.string().max(50_000).optional(),
  categoryId: DecimalIdSchema.optional(),
  tagIds: z.array(DecimalIdSchema).max(3).optional(),
  assetIds: z.array(DecimalIdSchema).max(20).optional(),
  aiAssisted: z.boolean().optional(),
  publishMode: z.enum(["discussion", "work"]).optional(),
  workDraft: TopicWorkDraftPartialSchema.nullable().optional(),
  baseVersion: z.number().int().min(0),
});
export type DraftContent = z.infer<typeof DraftContentSchema>;

export const PublicAuthorSummarySchema = z.strictObject({
  id: DecimalIdSchema,
  username: UsernameSchema,
  displayName: z.string().min(1).max(40),
  avatarUrl: SafeLocalPathSchema.nullable().optional(),
  level: z.number().int().min(1).optional(),
  isOp: z.boolean().optional(),
  isModerator: z.boolean().optional(),
});

export const CategorySummarySchema = z.strictObject({
  id: DecimalIdSchema,
  slug: SlugSchema,
  name: z.string().min(1).max(60),
  description: z.string().max(240).optional(),
  icon: TrustedIconSchema.optional(),
  color: HexColorSchema.optional(),
  position: z.number().int().min(0).optional(),
  isQa: z.boolean().optional(),
});

export const TagSummarySchema = z.strictObject({
  id: DecimalIdSchema,
  slug: SlugSchema,
  name: z.string().min(1).max(40),
  usage: z.number().int().min(0).optional(),
});

export const TopicSchema = z.strictObject({
  id: DecimalIdSchema,
  title: z.string().min(1).max(160),
  bodyHtml: z.string().optional(),
  bodyMd: z.string().optional(),
  status: ContentStatusSchema,
  version: z.number().int().min(0),
  category: CategorySummarySchema.optional(),
  author: PublicAuthorSummarySchema.optional(),
  tags: z.array(TagSummarySchema).max(3).optional(),
  replyCount: z.number().int().min(0).optional(),
  lastVisibleFloor: z.number().int().min(1).nullable().optional(),
  lastBumpAt: IsoDateTimeSchema.nullable().optional(),
  acceptedId: DecimalIdSchema.nullable().optional(),
  recommendedId: DecimalIdSchema.nullable().optional(),
  flags: z.strictObject({
    locked: z.boolean(),
    featured: z.boolean(),
    pinned: z.boolean(),
    aiAssisted: z.boolean(),
    demoted: z.boolean().optional(),
  }).optional(),
  createdAt: IsoDateTimeSchema.optional(),
  updatedAt: IsoDateTimeSchema.optional(),
});
export type TopicDto = z.infer<typeof TopicSchema>;

export const CommentSchema = z.strictObject({
  id: DecimalIdSchema,
  topicId: DecimalIdSchema.optional(),
  floor: z.number().int().min(1).nullable().optional(),
  parentId: DecimalIdSchema.nullable().optional(),
  author: PublicAuthorSummarySchema.optional(),
  bodyHtml: z.string().optional(),
  bodyMd: z.string().optional(),
  status: ContentStatusSchema,
  version: z.number().int().min(0),
  collapsed: z.boolean().optional(),
  aiAssisted: z.boolean().optional(),
  activityPhrase: z.boolean().optional(),
  likes: z.number().int().min(0).optional(),
  dislikes: z.number().int().min(0).optional(),
  createdAt: IsoDateTimeSchema.optional(),
});
export type CommentDto = z.infer<typeof CommentSchema>;

/** 评论写入响应（兼容普通评论与评论同步报名）。 */
export const ReplyWriteSchema = z.strictObject({
  id: DecimalIdSchema,
  version: z.number().int().min(0),
  status: z.string().min(1).max(64),
  floor: z.number().int().min(1).optional(),
  location: SafeLocalPathSchema.optional(),
  participation: ParticipationSchema.optional(),
});
export type ReplyWriteDto = z.infer<typeof ReplyWriteSchema>;

export const AssetSchema = z.strictObject({
  id: DecimalIdSchema,
  url: SafeLocalPathSchema,
  mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
  bytes: z.number().int().min(1).max(10_485_760),
  width: z.number().int().min(1).max(10_000).optional(),
  height: z.number().int().min(1).max(10_000).optional(),
});
export type AssetDto = z.infer<typeof AssetSchema>;

/** 依赖健康检查单项（对齐 src/lib/health/checks.ts）。 */
export const DependencyCheckSchema = z.strictObject({
  status: z.enum(["ok", "degraded", "down", "disabled"]),
  latencyMs: z.number().int().min(0).optional(),
  errorCode: z.string().min(1).max(64).optional(),
});

/** 探针响应 DTO（兼容 /api/healthz liveness 与 /api/readyz readiness）。 */
export const HealthSchema = z.union([
  z.strictObject({
    status: z.literal("ok"),
    version: z.string().min(1).max(64),
    requestId: z.string().min(1).max(64),
  }),
  z.strictObject({
    status: z.enum(["ready", "not_ready"]),
    version: z.string().min(1).max(64),
    checks: z.strictObject({
      database: DependencyCheckSchema,
      redis: DependencyCheckSchema,
    }),
  }),
]);
export type HealthDto = z.infer<typeof HealthSchema>;

/** 列表主题摘要行（强类型 Page.items）。 */
export const TopicListItemSchema = z.strictObject({
  id: DecimalIdSchema,
  title: z.string().min(1).max(120),
  category: CategorySummarySchema,
  author: PublicAuthorSummarySchema,
  tags: z.array(TagSummarySchema).max(3),
  replyCount: z.number().int().min(0),
  lastVisibleFloor: z.number().int().min(1).nullable(),
  lastBumpAt: IsoDateTimeSchema.nullable(),
  flags: z.strictObject({
    locked: z.boolean(),
    featured: z.boolean(),
    pinned: z.boolean(),
    aiAssisted: z.boolean(),
  }),
});

/** 回复列表撤回/移除占位（docs/13）。 */
export const CommentPlaceholderSchema = z.strictObject({
  floor: z.number().int().min(1),
  status: z.enum(["withdrawn", "removed", "hidden", "deleted"]),
});

export const CommentPageItemSchema = z.union([
  CommentSchema,
  CommentPlaceholderSchema,
]);

/** 搜索结果行（仅公开主题摘要）。 */
export const SearchResultItemSchema = z.strictObject({
  id: DecimalIdSchema,
  title: z.string().min(1).max(120),
  snippet: z.string().max(400),
  category: CategorySummarySchema,
  author: PublicAuthorSummarySchema,
  tags: z.array(TagSummarySchema).max(3),
  publishedAt: IsoDateTimeSchema,
});

export const TopicsListQuerySchema = z.strictObject({
  category: SlugSchema.optional(),
  tag: SlugSchema.optional(),
  sort: TopicSortSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const TagSuggestQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(40),
});

export const ProposeTagRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
});

export const CreateTopicRequestSchema = z.strictObject({
  title: z.string().trim().min(5).max(120),
  /** 正文保留原始缩进、Tab 与行尾硬换行，不在 Zod 阶段执行 trim() */
  body: z
    .string()
    .max(50_000)
    .refine((v) => [...v].length <= 50_000, "正文不能超过 50,000 个字符")
    .refine((v) => [...v.trim()].length >= 10, "正文去除首尾空白后至少 10 个字符"),
  categoryId: DecimalIdSchema,
  tagIds: z.array(DecimalIdSchema).max(3),
  assetIds: z.array(DecimalIdSchema).max(10).optional(),
  aiAssisted: z.boolean(),
  draftId: DecimalIdSchema.optional(),
  draftVersion: z.number().int().min(0).optional(),
  turnstile: z.string().trim().min(1).max(2048).optional(),
  signals: EditorSignalsSchema.optional(),
  work: TopicWorkDraftInputSchema.optional(),
});

export const UpdateTopicRequestSchema = z
  .strictObject({
    title: z.string().trim().min(5).max(120).optional(),
    body: z
      .string()
      .max(50_000)
      .refine((v) => [...v].length <= 50_000, "正文不能超过 50,000 个字符")
      .refine((v) => [...v.trim()].length >= 10, "正文去除首尾空白后至少 10 个字符")
      .optional(),
    categoryId: DecimalIdSchema.optional(),
    tagIds: z.array(DecimalIdSchema).max(3).optional(),
    assetIds: z.array(DecimalIdSchema).max(10).optional(),
    aiAssisted: z.boolean().optional(),
  })
  .refine(
    (v) => Object.values(v).some((item) => item !== undefined),
    "PATCH 至少提供一个可更新字段",
  );

export const AcceptAnswerRequestSchema = z.strictObject({
  commentId: DecimalIdSchema.optional(),
  reason: z.string().trim().max(500).optional(),
});

export const TopicCommentsQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  only_op: OnlyOpSchema.optional(),
});

export const CreateCommentRequestSchema = z.strictObject({
  body: z
    .string()
    .max(10_000)
    .refine((v) => [...v].length <= 10_000, "回复不能超过 10,000 个字符")
    .refine((v) => [...v.trim()].length >= 1, "回复不能为空"),
  parentId: DecimalIdSchema.optional(),
  assetIds: z.array(DecimalIdSchema).max(4).optional(),
  aiAssisted: z.boolean(),
  draftId: DecimalIdSchema.optional(),
  draftVersion: z.number().int().min(0).optional(),
  turnstile: z.string().trim().min(1).max(2048).optional(),
  signals: EditorSignalsSchema.optional(),
  participation: JoinByReplySchema.optional(),
  experience: CommentExperienceSchema.optional(),
});

export const UpdateCommentRequestSchema = z.strictObject({
  body: z
    .string()
    .max(10_000)
    .refine((v) => [...v].length <= 10_000, "回复不能超过 10,000 个字符")
    .refine((v) => [...v.trim()].length >= 1, "回复不能为空"),
  aiAssisted: z.boolean().optional(),
  assetIds: z.array(DecimalIdSchema).max(4).optional(),
});

export const SaveDraftRequestSchema = z.strictObject({
  content: DraftContentSchema,
});

export const DraftContextParamsSchema = z.strictObject({
  context: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9:_-]+$/),
});

export const PreviewRequestSchema = z.strictObject({
  body: z
    .string()
    .max(50_000)
    .refine((v) => [...v].length <= 50_000, "预览正文不能超过 50,000 个字符"),
  scopePrefix: z.string().trim().regex(/^[a-z0-9_-]{1,24}$/i).optional(),
});

export const PutReactionRequestSchema = z.strictObject({
  targetType: ReactionTargetTypeSchema,
  targetId: DecimalIdSchema,
  value: ReactionValueSchema,
});

export const PutBookmarkRequestSchema = z.strictObject({
  targetType: ReactionTargetTypeSchema,
  targetId: DecimalIdSchema,
  enabled: z.boolean(),
});

export const CreateAwardTipRequestSchema = z.strictObject({
  targetType: ReactionTargetTypeSchema,
  targetId: DecimalIdSchema,
});

export const CreateReportRequestSchema = z.strictObject({
  targetType: ReportTargetTypeSchema,
  targetId: DecimalIdSchema,
  reason: ReportReasonSchema,
  detail: z.string().trim().max(500).optional(),
});

export const CreateAppealRequestSchema = z.strictObject({
  caseId: DecimalIdSchema,
  statement: z.string().trim().min(10).max(2000),
});

export const SearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(80),
  category: SlugSchema.optional(),
  tag: SlugSchema.optional(),
  author: UsernameSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const UploadPurposeSchema = z.enum([
  "topic",
  "comment",
  "avatar",
  "brand",
  "announcement",
]);

export const UploadAssetMetaSchema = z.strictObject({
  purpose: UploadPurposeSchema,
  alt: z.string().trim().max(200).optional(),
});

export const BulkIdsSchema = DecimalIdListSchema;
