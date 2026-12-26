import { z } from "zod";
import { ERROR_HTTP_STATUS, type ErrorCode } from "@/lib/http/errors";

/**
 * 权限等级（严格对应 contracts/routes.def 与 contracts/openapi.json x-access）。
 * G: 公开或持特定挑战
 * U: 登录会话
 * R: 近期认证（5 分钟内重新验证）
 * M: 版主及以上（按分类范围核验）
 * A: 管理员及以上
 * O: 所有者
 * I: 内网探针
 */
export const AccessLevelSchema = z.enum(["G", "U", "R", "M", "A", "O", "I"]);
export type AccessLevel = z.infer<typeof AccessLevelSchema>;

export const HttpMethodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type HttpMethod = z.infer<typeof HttpMethodSchema>;

/** 大整数 ID 以十进制字符串序列化（无前导零）。 */
export const DecimalIdSchema = z
  .string()
  .regex(/^[1-9][0-9]*$/, "ID 必须为正整数十进制字符串");
export type DecimalId = z.infer<typeof DecimalIdSchema>;

export const DecimalIdListSchema = z
  .array(DecimalIdSchema)
  .max(100, "ID 列表最多 100 项");

export const IsoDateTimeSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/,
    "时间必须为 ISO 8601 格式",
  );

export const DateKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须为 YYYY-MM-DD 格式");

/** 仅允许本站绝对路径，拒绝双斜线、反斜线、控制符及开放跳转。 */
export const SafeLocalPathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (value) =>
      value.startsWith("/") &&
      !value.startsWith("//") &&
      !value.includes("\\") &&
      !/[\u0000-\u001f\u007f]/.test(value),
    "路径必须为安全的本站相对路径",
  );

export const EmailInputSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "邮箱格式不正确");

export const UsernameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{2,23}$/, "用户名须以字母开头，3–24 位字母数字或下划线");

/** 密码长度按 Unicode 码点计数 15–128，NFC 规范化，不 trim、不截断。 */
export const PasswordInputSchema = z
  .string()
  .min(1, "密码不能为空")
  .refine((val) => {
    const count = [...val.normalize("NFC")].length;
    return count >= 15 && count <= 128;
  }, "密码长度须为 15–128 个字符（允许空格）");

export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "标识须为小写字母、数字、连字符或下划线");

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "颜色须为 6 位十六进制值");

/** 受信系统图标白名单（源自 assets/ui）。 */
export const TrustedIconSchema = z.enum([
  "Activity",
  "Award",
  "Bell",
  "Bookmark",
  "BookOpen",
  "CalendarCheck",
  "ChartNoAxesColumn",
  "Check",
  "CheckCheck",
  "CircleAlert",
  "CircleHelp",
  "Clock3",
  "CloudUpload",
  "Code",
  "Compass",
  "Database",
  "ExternalLink",
  "Eye",
  "FileText",
  "Flag",
  "Flame",
  "FolderOpen",
  "Gift",
  "Hash",
  "Heart",
  "House",
  "Image",
  "Inbox",
  "KeyRound",
  "LayoutDashboard",
  "Link",
  "ListChecks",
  "Lock",
  "Mail",
  "Megaphone",
  "MessageSquareText",
  "MessagesSquare",
  "PenLine",
  "ScrollText",
  "Search",
  "Settings",
  "ShieldAlert",
  "ShieldCheck",
  "Star",
  "Tags",
  "Ticket",
  "Trophy",
  "User",
  "Users",
]);
export type TrustedIcon = z.infer<typeof TrustedIconSchema>;

/** 头像框系统键白名单。 */
export const AvatarFrameKeySchema = z.enum([
  "none",
  "slate_ring",
  "amber_ring",
  "emerald_ring",
  "indigo_ring",
  "starlight",
]);
export type AvatarFrameKey = z.infer<typeof AvatarFrameKeySchema>;

export const ReasonTextSchema = z.string().trim().min(5, "原因至少 5 个字符").max(500, "原因最多 500 个字符");
export const OptionalReasonSchema = z.string().trim().max(500).optional();

export const PageNumberSchema = z.coerce.number().int().min(1).max(10_000).default(1);
export const PageSizeSchema = z.coerce.number().int().min(1).max(100).default(25);
export const VersionSchema = z.number().int().min(0);
export const PositiveVersionSchema = z.number().int().min(1);

export const ErrorCodeSchema = z.enum(
  Object.keys(ERROR_HTTP_STATUS) as [ErrorCode, ...ErrorCode[]],
);

export const ErrorDetailValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(256)).max(50),
  z.array(
    z.strictObject({
      path: z.string(),
      message: z.string(),
    }),
  ).max(50),
]);

export const ApiErrorBodySchema = z.strictObject({
  code: ErrorCodeSchema,
  message: z.string().min(1),
  requestId: z.string().min(1),
  details: z.record(z.string(), ErrorDetailValueSchema).optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

export const ApiErrorEnvelopeSchema = z.strictObject({
  ok: z.literal(false),
  error: ApiErrorBodySchema,
});

export function apiSuccessEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.strictObject({
    ok: z.literal(true),
    data: dataSchema,
  });
}

export const EmptyObjectSchema = z.strictObject({});

export const DoneSchema = z.strictObject({
  ok: z.boolean(),
});
export type DoneDto = z.infer<typeof DoneSchema>;

export const WriteSchema = z.strictObject({
  id: DecimalIdSchema,
  version: z.number().int().min(0),
  status: z.string().min(1).max(64),
  floor: z.number().int().min(1).optional(),
  location: SafeLocalPathSchema.optional(),
});
export type WriteDto = z.infer<typeof WriteSchema>;

export const QueuedSchema = z.strictObject({
  accepted: z.boolean(),
  message: z.string().min(1).max(200),
});
export type QueuedDto = z.infer<typeof QueuedSchema>;

export const JobSchema = z.strictObject({
  id: DecimalIdSchema,
  status: z.enum([
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "dead",
    "expired",
  ]),
  kind: z.string().min(1).max(64).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  expiresAt: IsoDateTimeSchema.optional(),
  reason: z.string().max(500).optional(),
});
export type JobDto = z.infer<typeof JobSchema>;

export const PreviewSchema = z.strictObject({
  html: z.string(),
  toc: z.array(
    z.strictObject({
      level: z.number().int().min(1).max(6),
      text: z.string().max(200),
      slug: z.string().max(200),
    }),
  ).max(200),
});
export type PreviewDto = z.infer<typeof PreviewSchema>;

export const BatchItemResultSchema = z.strictObject({
  id: DecimalIdSchema,
  ok: z.boolean(),
  status: z.enum(["succeeded", "skipped", "failed"]).optional(),
  code: ErrorCodeSchema.optional(),
  message: z.string().max(200).optional(),
});

export const BatchSchema = z.strictObject({
  items: z.array(BatchItemResultSchema).max(100),
});
export type BatchDto = z.infer<typeof BatchSchema>;

export const PageMetaSchema = z.strictObject({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  hasMore: z.boolean(),
  total: z.number().int().min(0).optional(),
});

/** 通用分页 DTO：使用判别集合或具体行 Schema 实例化。 */
export function pageSchema<T extends z.ZodType>(itemSchema: T) {
  return z.strictObject({
    items: z.array(itemSchema).max(100),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    hasMore: z.boolean(),
    total: z.number().int().min(0).optional(),
  });
}

/** 开放对象严格 JSON 标量值（用于只读审计/快照差异，严禁无类型透传）。 */
export const JsonPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
export const SafeRecordValueSchema = z.union([
  JsonPrimitiveSchema,
  z.array(JsonPrimitiveSchema).max(50),
  z.record(z.string().max(64), JsonPrimitiveSchema),
]);

/** 严格通用记录信封（仅给需要统一 Record 外形的查询响应复用，内部 fields 为强类型集合）。 */
export function recordSchema<T extends z.ZodType>(fieldsSchema: T) {
  return z.strictObject({
    id: DecimalIdSchema.optional(),
    version: z.number().int().min(0).optional(),
    status: z.string().min(1).max(64).optional(),
    fields: fieldsSchema,
  });
}

export const IdParamSchema = z.strictObject({
  id: DecimalIdSchema,
});
