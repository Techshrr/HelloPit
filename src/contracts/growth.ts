import { z } from "zod";
import {
  DateKeySchema,
  DecimalIdSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  ReasonTextSchema,
  SafeLocalPathSchema,
  SlugSchema,
} from "./common";
import {
  GrowthEventsSchema,
  GrowthLevelsArraySchema,
  GrowthRepairSchema,
  LevelBenefitsSchema,
  TaskEventKeySchema,
  TaskPeriodTypeSchema,
} from "./settings";
import { HexColorSchema, TrustedIconSchema } from "./common";

/** 公开排行榜单行（严格对齐 docs/20）。 */
export const PublicRankingRowSchema = z.strictObject({
  rank: z.number().int().min(1),
  score: z.number().int().min(0),
  displayName: z.string().min(1).max(40),
  avatarUrl: SafeLocalPathSchema.nullable(),
  profileUrl: SafeLocalPathSchema,
  level: z.number().int().min(1),
});

/** 公开等级权益行（GET /growth/levels）。 */
export const PublicLevelRuleRowSchema = z.strictObject({
  level: z.number().int().min(1).max(50),
  name: z.string().trim().min(1).max(20),
  minXp: z.number().int().min(0).max(1_000_000),
  benefits: LevelBenefitsSchema,
  icon: TrustedIconSchema.optional(),
  color: HexColorSchema.optional(),
});

export const RankingBoardSchema = z.enum([
  "level",
  "checkin",
  "contribution",
  "activity",
]);
export type RankingBoard = z.infer<typeof RankingBoardSchema>;

export const RankingPeriodSchema = z.enum(["week", "month", "all"]);
export type RankingPeriod = z.infer<typeof RankingPeriodSchema>;

export const GrowthSchema = z.strictObject({
  xp: z.number().int().min(0),
  level: z.number().int().min(1),
  levelName: z.string().min(1).max(32),
  nextLevelXp: z.number().int().min(0).nullable(),
  progressPercent: z.number().min(0).max(100),
  todayXp: z.number().int().min(0).optional(),
  showLevel: z.boolean().optional(),
  joinRanking: z.boolean().optional(),
});
export type GrowthDto = z.infer<typeof GrowthSchema>;

export const GrowthHistoryQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  kind: z.enum(["reward", "reversal", "adjustment"]).optional(),
});

export const GrowthVisibilityRequestSchema = z.strictObject({
  showLevel: z.boolean(),
  joinRanking: z.boolean(),
});

export const CheckInCalendarQuerySchema = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/, "月份格式须为 YYYY-MM").optional(),
});

export const CalendarDayItemSchema = z.strictObject({
  day: DateKeySchema,
  kind: z.enum(["actual", "repair", "missed", "today", "future", "locked"]),
  canRepair: z.boolean(),
  reason: z.string().max(120).optional(),
});

export const CalendarSchema = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  timezone: z.string().min(1).max(64),
  days: z.array(CalendarDayItemSchema).max(31),
  repairRemaining: z.number().int().min(0),
  actualStreak: z.number().int().min(0).optional(),
  displayStreak: z.number().int().min(0).optional(),
  longest: z.number().int().min(0).optional(),
  totalActual: z.number().int().min(0).optional(),
});
export type CalendarDto = z.infer<typeof CalendarSchema>;

export const AttendanceSchema = z.strictObject({
  day: DateKeySchema,
  already: z.boolean(),
  kind: z.enum(["actual", "repair"]),
  xp: z.number().int().min(0),
  streak: z.number().int().min(0),
  actualStreak: z.number().int().min(0),
  totalActual: z.number().int().min(0),
  level: z.number().int().min(1),
});
export type AttendanceDto = z.infer<typeof AttendanceSchema>;

export const RepairCheckInRequestSchema = z.strictObject({
  day: DateKeySchema,
  confirm: z.literal(true),
});

export const TasksQuerySchema = z.strictObject({
  type: z.enum(["once", "day", "lifetime", "claimed"]).optional(),
  page: PageNumberSchema.optional(),
});

export const TaskItemSchema = z.strictObject({
  id: DecimalIdSchema,
  slug: SlugSchema,
  title: z.string().min(1).max(80),
  target: z.number().int().min(1).max(365),
  progress: z.number().int().min(0),
  rewardXp: z.number().int().min(0).max(100),
  badgeSlug: SlugSchema.nullable().optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional(),
  state: z.enum(["active", "claimable", "claimed", "expired", "reversed"]),
  action: SafeLocalPathSchema.nullable().optional(),
});

export const TaskResultSchema = z.strictObject({
  id: DecimalIdSchema,
  state: z.enum(["claimed", "already_claimed"]),
  xp: z.number().int().min(0),
  badgeSlug: SlugSchema.nullable().optional(),
});
export type TaskResultDto = z.infer<typeof TaskResultSchema>;

export const RankingsQuerySchema = z.strictObject({
  board: RankingBoardSchema,
  period: RankingPeriodSchema,
  page: PageNumberSchema.optional(),
});

export const RankingsMeQuerySchema = z.strictObject({
  board: RankingBoardSchema,
  period: RankingPeriodSchema,
});

export const RankSchema = z.strictObject({
  board: RankingBoardSchema,
  period: RankingPeriodSchema,
  rank: z.number().int().min(1).nullable(),
  score: z.number().int().min(0).optional(),
  updatedAt: IsoDateTimeSchema.optional(),
});
export type RankDto = z.infer<typeof RankSchema>;

export const UpdateGrowthRulesRequestSchema = z.strictObject({
  mode: z.enum(["preview", "publish", "revert"]),
  reason: ReasonTextSchema,
  fields: z.union([
    z.strictObject({
      levels: GrowthLevelsArraySchema,
      events: GrowthEventsSchema,
      repair: GrowthRepairSchema,
    }),
    z.strictObject({
      revision: z.number().int().min(1),
    }),
  ]),
});

export const AdjustGrowthRequestSchema = z.strictObject({
  userId: DecimalIdSchema,
  quantity: z
    .number()
    .int()
    .min(-1000)
    .max(1000)
    .refine((n) => n !== 0, "调整数量必须为非零整数"),
  caseId: DecimalIdSchema,
  reason: ReasonTextSchema,
});

export const AdminTaskFieldsSchema = z.strictObject({
  slug: SlugSchema,
  title: z.string().trim().min(2).max(80),
  type: TaskPeriodTypeSchema,
  event: TaskEventKeySchema,
  target: z.number().int().min(1).max(365),
  xp: z.number().int().min(0).max(100),
  badgeSlug: SlugSchema.nullable().optional(),
  startsAt: IsoDateTimeSchema.optional(),
  endsAt: IsoDateTimeSchema.nullable().optional(),
  enabled: z.boolean(),
});

export const CreateAdminTaskRequestSchema = z.strictObject({
  fields: AdminTaskFieldsSchema,
});

export const UpdateAdminTaskRequestSchema = z.strictObject({
  fields: AdminTaskFieldsSchema.partial().refine(
    (v) => Object.values(v).some((item) => item !== undefined),
    "PATCH 至少提供一个字段",
  ),
  reason: ReasonTextSchema,
});

export const ToggleRankingRequestSchema = z.strictObject({
  board: RankingBoardSchema,
  enabled: z.boolean(),
  reason: ReasonTextSchema,
});

export const RebuildRankingRequestSchema = z.strictObject({
  board: RankingBoardSchema,
  period: RankingPeriodSchema,
  reason: ReasonTextSchema,
});
