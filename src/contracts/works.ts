import { z } from "zod";
import { DecimalIdSchema, IsoDateTimeSchema, PageNumberSchema, SafeLocalPathSchema } from "./common";

export const WorkKindSchema = z.enum(["tool", "agent", "game", "simulator", "miniprogram", "app"]);
export type WorkKind = z.infer<typeof WorkKindSchema>;

export const WorkDeliverySchema = z.enum([
  "local_module",
  "interactive_demo",
  "prerecorded",
  "rule_demo",
  "external_web",
  "intro_only",
]);
export type WorkDelivery = z.infer<typeof WorkDeliverySchema>;

export const WorkDisplayStatusSchema = z.enum(["draft", "published", "paused", "disabled", "hidden"]);
export type WorkDisplayStatus = z.infer<typeof WorkDisplayStatusSchema>;

export const WorkReviewStateSchema = z.enum(["draft", "submitted", "approved", "rejected", "paused", "revoked"]);
export type WorkReviewState = z.infer<typeof WorkReviewStateSchema>;

export const ControlledModuleKeySchema = z.enum(["paper-wing", "tide-lab", "note-pick", "color-keep"]);
export type ControlledModuleKey = z.infer<typeof ControlledModuleKeySchema>;

export const WorkMediaStatusSchema = z.enum([
  "pending_scan",
  "scanning",
  "scan_unavailable",
  "scan_failed",
  "rejected_format",
  "infected",
  "pending_review",
  "ready",
  "disabled",
  "deleted",
]);
export type WorkMediaStatus = z.infer<typeof WorkMediaStatusSchema>;

/** 无代码互动步骤（2–8 步，每步 1–3 个跳转选项） */
export const DemoStepChoiceSchema = z.strictObject({
  label: z.string().trim().min(1).max(40),
  nextStepId: z.string().trim().min(1).max(32),
});

export const DemoStepSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-z0-9_-]{1,32}$/i),
  title: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(300),
  imageAssetId: DecimalIdSchema.nullable().optional(),
  imageAlt: z.string().trim().max(120).optional(),
  resultSummary: z.string().trim().max(240).optional(),
  choices: z.array(DemoStepChoiceSchema).max(3),
});
export type DemoStep = z.infer<typeof DemoStepSchema>;

export const InteractiveDemoManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  startStepId: z.string().trim().min(1).max(32),
  steps: z.array(DemoStepSchema).min(2).max(8),
});
export type InteractiveDemoManifest = z.infer<typeof InteractiveDemoManifestSchema>;

/** 受控平台模块参数（严格数值范围，零动态代码） */
export const PaperWingManifestSchema = z.strictObject({
  moduleKey: z.literal("paper-wing"),
  schemaVersion: z.literal(1),
  lateGateRadius: z.number().int().min(65).max(105).default(71),
  earlyGateRadius: z.number().int().min(80).max(110).default(92),
});

export const TideLabManifestSchema = z.strictObject({
  moduleKey: z.literal("tide-lab"),
  schemaVersion: z.literal(1),
  defaultFreq: z.number().int().min(1).max(8).default(4),
  defaultPhase: z.number().int().min(0).max(360).default(40),
});

export const NotePickManifestSchema = z.strictObject({
  moduleKey: z.literal("note-pick"),
  schemaVersion: z.literal(1),
});

export const ColorKeepManifestSchema = z.strictObject({
  moduleKey: z.literal("color-keep"),
  schemaVersion: z.literal(1),
  defaultHue: z.number().int().min(0).max(359).default(197),
  defaultSpread: z.number().int().min(1).max(75).default(26),
  defaultLum: z.number().int().min(30).max(72).default(54),
});

export const WorkManifestSchema = z.union([
  PaperWingManifestSchema,
  TideLabManifestSchema,
  NotePickManifestSchema,
  ColorKeepManifestSchema,
  InteractiveDemoManifestSchema,
  z.strictObject({ schemaVersion: z.literal(1).optional(), note: z.string().max(240).optional() }),
]);

/** 评论附带的最小结构化体验摘要（严格白名单字段，绝不含原始输入/隐私文本） */
export const CommentExperienceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    versionId: DecimalIdSchema,
    schemaVersion: z.literal(1),
    kind: z.literal("paper_wing"),
    values: z.strictObject({
      ringsPassed: z.number().int().min(0).max(50),
      durationSeconds: z.number().int().min(1).max(120),
      routeIndex: z.number().int().min(1).max(999).optional(),
    }),
  }),
  z.strictObject({
    versionId: DecimalIdSchema,
    schemaVersion: z.literal(1),
    kind: z.literal("wave"),
    values: z.strictObject({
      frequency: z.number().int().min(1).max(8),
      phaseDegrees: z.number().int().min(0).max(360),
    }),
  }),
  z.strictObject({
    versionId: DecimalIdSchema,
    schemaVersion: z.literal(1),
    kind: z.literal("agent_rule"),
    values: z.strictObject({
      itemCount: z.number().int().min(1).max(100),
      unassignedCount: z.number().int().min(0).max(100),
    }),
  }),
  z.strictObject({
    versionId: DecimalIdSchema,
    schemaVersion: z.literal(1),
    kind: z.literal("palette"),
    values: z.strictObject({
      hue: z.number().int().min(0).max(359),
      spread: z.number().int().min(1).max(75),
      lum: z.number().int().min(30).max(72),
    }),
  }),
  z.strictObject({
    versionId: DecimalIdSchema,
    schemaVersion: z.literal(1),
    kind: z.literal("interactive_demo"),
    values: z.strictObject({
      completedSteps: z.number().int().min(1).max(8),
      endStepId: z.string().trim().regex(/^[a-z0-9_-]{1,32}$/i),
    }),
  }),
]);
export type CommentExperienceInput = z.infer<typeof CommentExperienceSchema>;

/** 主题内可选作品草稿（附在 POST /api/topics，提交态严格校验） */
export const TopicWorkDraftInputSchema = z.strictObject({
  kind: WorkKindSchema,
  label: z.string().trim().min(1).max(32),
  tagline: z.string().trim().min(2).max(120),
  ask: z.string().trim().max(200).optional(),
  changeNote: z.string().trim().max(400).optional(),
  privacyNote: z.string().trim().max(300).optional(),
  runtimeNote: z.string().trim().max(300).optional(),
  delivery: WorkDeliverySchema,
  moduleKey: ControlledModuleKeySchema.nullable().optional(),
  externalUrl: z.string().trim().max(2048).nullable().optional(),
  externalRequiresLogin: z.boolean().optional(),
  manifest: WorkManifestSchema.optional(),
  coverAssetId: DecimalIdSchema.nullable().optional(),
  coverAlt: z.string().trim().max(120).optional(),
  mediaAssetIds: z.array(DecimalIdSchema).max(9).optional(),
  rightsConfirmed: z.boolean().optional(),
});
export type TopicWorkDraftInput = z.infer<typeof TopicWorkDraftInputSchema>;

/** 主题草稿保存态宽松 schema（允许 label/tagline 暂空，刷新恢复不丢表单配置） */
export const TopicWorkDraftPartialSchema = z.strictObject({
  kind: WorkKindSchema,
  label: z.string().max(32).optional(),
  tagline: z.string().max(120).optional(),
  ask: z.string().max(200).optional(),
  changeNote: z.string().max(400).optional(),
  privacyNote: z.string().max(300).optional(),
  runtimeNote: z.string().max(300).optional(),
  delivery: WorkDeliverySchema,
  moduleKey: ControlledModuleKeySchema.nullable().optional(),
  externalUrl: z.string().max(2048).nullable().optional(),
  externalRequiresLogin: z.boolean().optional(),
  manifest: WorkManifestSchema.optional(),
  coverAssetId: DecimalIdSchema.nullable().optional(),
  coverAlt: z.string().max(120).optional(),
  mediaAssetIds: z.array(DecimalIdSchema).max(9).optional(),
  rightsConfirmed: z.boolean().optional(),
});
export type TopicWorkDraftPartial = z.infer<typeof TopicWorkDraftPartialSchema>;

export const CreateWorkVersionRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(32),
  tagline: z.string().trim().min(2).max(120),
  changeNote: z.string().trim().max(400).default(""),
  ask: z.string().trim().max(200).default(""),
  privacyNote: z.string().trim().max(300).default(""),
  runtimeNote: z.string().trim().max(300).default(""),
  delivery: WorkDeliverySchema,
  moduleKey: ControlledModuleKeySchema.nullable().optional(),
  externalUrl: z.string().trim().max(2048).nullable().optional(),
  externalRequiresLogin: z.boolean().optional(),
  manifest: WorkManifestSchema.optional(),
  coverAssetId: DecimalIdSchema.nullable().optional(),
  coverAlt: z.string().trim().max(120).default(""),
  mediaAssetIds: z.array(DecimalIdSchema).max(9).default([]),
  feedbackIds: z.array(DecimalIdSchema).max(50).default([]),
  rightsConfirmed: z.boolean().default(false),
});

export const SubmitWorkVersionRequestSchema = z.strictObject({
  version: z.number().int().min(1).optional(),
  feedbackIds: z.array(DecimalIdSchema).max(50).optional(),
  rightsConfirmed: z.boolean().default(true),
});

export const WorkFeedbackRequestSchema = z.strictObject({
  state: z.enum(["adopted", "planned", "deferred"]),
  note: z.string().trim().max(300).default(""),
  originVersionId: DecimalIdSchema.nullable().optional(),
});

export const WorkRetestRequestSchema = z.strictObject({
  feedbackId: DecimalIdSchema,
  result: z.enum(["improved", "still_broken"]),
  note: z.string().trim().max(300).default(""),
});

export const AdminWorkReviewRequestSchema = z.strictObject({
  action: z.enum(["approve", "reject", "pause", "revoke"]),
  reason: z.string().trim().max(400).default(""),
  expectedVersion: z.number().int().min(1).optional(),
});

export const AdminWorkControlRequestSchema = z.strictObject({
  scope: z.enum(["work", "module", "domain", "digest"]),
  targetKey: z.string().trim().min(1).max(255),
  enabled: z.boolean(),
  reason: z.string().trim().max(400).default(""),
});

export const AdminWorkFeatureRequestSchema = z.strictObject({
  featured: z.boolean(),
  featuredUntil: IsoDateTimeSchema.nullable().optional(),
  featuredNote: z.string().trim().max(200).nullable().optional(),
});

export const TopicReadStateRequestSchema = z.strictObject({
  lastReadFloor: z.number().int().min(0).max(1_000_000),
});

export const WorksListQuerySchema = z.strictObject({
  kind: WorkKindSchema.optional(),
  delivery: WorkDeliverySchema.optional(),
  runnable: z.enum(["0", "1"]).optional(),
  page: PageNumberSchema.optional(),
});

export const WorkVersionSummarySchema = z.strictObject({
  id: DecimalIdSchema,
  label: z.string(),
  tagline: z.string(),
  changeNote: z.string(),
  ask: z.string(),
  delivery: WorkDeliverySchema,
  moduleKey: ControlledModuleKeySchema.nullable(),
  reviewState: WorkReviewStateSchema,
  coverUrl: SafeLocalPathSchema.nullable(),
  coverAlt: z.string(),
  publishedAt: IsoDateTimeSchema.nullable(),
});
