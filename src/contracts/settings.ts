import { z } from "zod";
import {
  DecimalIdSchema,
  EmailInputSchema,
  HexColorSchema,
  IsoDateTimeSchema,
  ReasonTextSchema,
  SlugSchema,
  TrustedIconSchema,
} from "./common";

/** 站点配置分区枚举（严格对齐 contracts/settings.json 全部 16 个顶层键）。 */
export const SettingsSectionSchema = z.enum([
  "site",
  "brand",
  "registration",
  "seed",
  "features",
  "community",
  "moderation",
  "seo",
  "privacy",
  "mail",
  "growth",
  "taskSeeds",
  "giveaways",
  "outbound",
  "moderators",
  "topicAuthor",
]);
export type SettingsSection = z.infer<typeof SettingsSectionSchema>;

export const SettingsModeSchema = z.enum(["draft", "publish", "revert"]);
export type SettingsMode = z.infer<typeof SettingsModeSchema>;

/** 1. site 分区：站名 2–40 / 简称 1–12 / 简介 10–160 */
export const SiteSectionSchema = z.strictObject({
  name: z.string().trim().min(2, "站名至少 2 个字符").max(40, "站名最多 40 个字符"),
  shortName: z.string().trim().min(1, "简称至少 1 个字符").max(12, "简称最多 12 个字符"),
  description: z.string().trim().min(10, "简介至少 10 个字符").max(160, "简介最多 160 个字符"),
  locale: z.enum(["zh-CN", "en"]),
  timezone: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_+\-\/]+$/, "无效时区标识"),
  public: z.boolean(),
  contactEmail: EmailInputSchema.nullable(),
  icp: z.string().trim().max(80).nullable(),
  policeRecord: z.string().trim().max(80).nullable(),
});
export type SiteSection = z.infer<typeof SiteSectionSchema>;

/** 2. brand 分区 */
export const BrandSectionSchema = z.strictObject({
  logoId: DecimalIdSchema.nullable(),
  darkLogoId: DecimalIdSchema.nullable(),
  iconId: DecimalIdSchema.nullable(),
  ogId: DecimalIdSchema.nullable(),
  theme: z.enum(["system", "light", "dark"]),
  accent: z.enum(["slate", "blue", "indigo", "emerald", "amber", "rose"]),
  fontSize: z.enum(["sm", "md", "lg"]),
  width: z.enum(["compact", "default", "wide"]),
  leftNav: z.boolean(),
});
export type BrandSection = z.infer<typeof BrandSectionSchema>;

/** 3. registration 分区 */
export const RegistrationSectionSchema = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(["open", "hybrid", "invite_only", "closed"]),
  githubVeteran: z.boolean(),
  minDays: z.number().int().min(0).max(3650),
  minPublicRepos: z.number().int().min(0).max(1000),
  monthlyInvites: z.number().int().min(0).max(50),
  inviteDays: z.number().int().min(1).max(90),
  pendingMinutes: z.number().int().min(5).max(120),
});
export type RegistrationSection = z.infer<typeof RegistrationSectionSchema>;

/** 4. seed 分区 */
export const SeedSectionSchema = z.strictObject({
  enabled: z.boolean(),
  launchAt: IsoDateTimeSchema.nullable(),
  windowDays: z.number().int().min(1).max(365),
  badge: SlugSchema,
  label: z.string().trim().min(1).max(20),
});
export type SeedSection = z.infer<typeof SeedSectionSchema>;

/** 5. features 分区 */
export const FeaturesSectionSchema = z.strictObject({
  google: z.boolean(),
  github: z.boolean(),
  oneTap: z.boolean(),
  turnstile: z.boolean(),
  editorTelemetry: z.boolean(),
  analytics: z.boolean(),
  onlineUpgrade: z.boolean(),
  meilisearch: z.boolean(),
  growth: z.boolean(),
  checkin: z.boolean(),
  repair: z.boolean(),
  tasks: z.boolean(),
  rankings: z.boolean(),
  giveaways: z.boolean(),
  memberGiveaways: z.boolean(),
  physicalPrizes: z.boolean(),
  works: z.boolean().default(false),
  workSubmissions: z.boolean().default(false),
  workRuntime: z.boolean().default(false),
  workFeatured: z.boolean().default(false),
  workSampleGallery: z.boolean().default(false),
  workImageUpload: z.boolean().default(false),
});
export type FeaturesSection = z.infer<typeof FeaturesSectionSchema>;

/** 6. community 分区 */
export const CommunitySectionSchema = z.strictObject({
  topicsPerPage: z.number().int().min(10).max(50),
  repliesPerPage: z.number().int().min(10).max(50),
  maxTags: z.number().int().min(1).max(3),
  hotThreshold: z.number().int().min(1).max(100),
  hotLimit: z.number().int().min(1).max(10),
  maxImageBytes: z.number().int().min(102_400).max(10_485_760),
  maxPinCount: z.number().int().min(0).max(10),
});
export type CommunitySection = z.infer<typeof CommunitySectionSchema>;

/** 7. moderation 分区 */
export const ModerationSectionSchema = z.strictObject({
  sandboxDays: z.number().int().min(1).max(90),
  requiredLikes: z.number().int().min(1).max(50),
  topicCooldownSeconds: z.number().int().min(60).max(86_400),
  replyCooldownSeconds: z.number().int().min(10).max(3600),
  dailyReplies: z.number().int().min(1).max(100),
  foldMinReports: z.number().int().min(2).max(20),
  trustedReputation: z.number().int().min(10).max(10_000),
  reviewAbove: z.number().int().min(50).max(100),
  inspectFrom: z.number().int().min(10).max(95),
}).refine((val) => val.inspectFrom <= val.reviewAbove, {
  message: "inspectFrom 不得高于 reviewAbove",
  path: ["inspectFrom"],
});
export type ModerationSection = z.infer<typeof ModerationSectionSchema>;

/** 8. seo 分区 */
export const SeoSectionSchema = z.strictObject({
  searchBots: z.enum(["allow", "disallow"]),
  trainingBots: z.enum(["allow", "disallow"]),
  blockedDomains: z.array(z.string().trim().min(1).max(253)).max(500),
  markdown: z.boolean(),
  feed: z.boolean(),
});
export type SeoSection = z.infer<typeof SeoSectionSchema>;

/** 9. privacy 分区 */
export const PrivacySectionSchema = z.strictObject({
  optionalDefault: z.boolean(),
  deletionGraceDays: z.number().int().min(1).max(30),
  exportHours: z.number().int().min(1).max(168),
  languages: z.array(z.enum(["zh-CN", "en"])).min(1).max(5),
});
export type PrivacySection = z.infer<typeof PrivacySectionSchema>;

/** 10. mail 分区（不包含任何 SMTP 密钥，密钥仅经 /admin/integrations/smtp 写入） */
export const MailSectionSchema = z.strictObject({
  fromNameOverride: z.string().trim().min(1).max(60).nullable(),
  fromEmail: EmailInputSchema.nullable(),
  replyTo: EmailInputSchema.nullable(),
  digestHour: z.number().int().min(0).max(23),
  interactionDefault: z.enum(["off", "instant", "daily"]),
});
export type MailSection = z.infer<typeof MailSectionSchema>;

/** 11. growth 分区 */
export const LevelBenefitsSchema = z.strictObject({
  maxDrafts: z.number().int().min(1).max(500),
  signatureMax: z.number().int().min(0).max(80),
  pins: z.number().int().min(0).max(5),
  frame: z.boolean(),
  customColor: z.boolean(),
  applyGiveaway: z.boolean(),
});

export const LevelRuleSchema = z.strictObject({
  level: z.number().int().min(1).max(50),
  name: z.string().trim().min(1).max(20),
  minXp: z.number().int().min(0).max(1_000_000),
  benefits: LevelBenefitsSchema,
  icon: TrustedIconSchema.optional(),
  color: HexColorSchema.optional(),
});

export const GrowthLevelsArraySchema = z
  .array(LevelRuleSchema)
  .min(1)
  .max(20)
  .superRefine((levels, ctx) => {
    for (let i = 0; i < levels.length; i++) {
      const cur = levels[i];
      if (!cur) continue;
      if (i === 0) {
        if (cur.level !== 1) {
          ctx.addIssue({ code: "custom", path: [i, "level"], message: "首档等级必须为 1" });
        }
        if (cur.minXp !== 0) {
          ctx.addIssue({ code: "custom", path: [i, "minXp"], message: "首档最低 XP 必须为 0" });
        }
      } else {
        const prev = levels[i - 1];
        if (!prev) continue;
        if (cur.level !== prev.level + 1) {
          ctx.addIssue({ code: "custom", path: [i, "level"], message: "等级编号必须连续递增" });
        }
        if (cur.minXp <= prev.minXp) {
          ctx.addIssue({ code: "custom", path: [i, "minXp"], message: "minXp 必须严格递增" });
        }
        if (
          cur.benefits.maxDrafts < prev.benefits.maxDrafts ||
          cur.benefits.signatureMax < prev.benefits.signatureMax ||
          cur.benefits.pins < prev.benefits.pins
        ) {
          ctx.addIssue({
            code: "custom",
            path: [i, "benefits"],
            message: "等级权益上限必须单调不降",
          });
        }
      }
    }
  });

export const GrowthEventsSchema = z.strictObject({
  checkin: z.number().int().min(0).max(100),
  streak: z.strictObject({
    "7": z.number().int().min(0).max(200),
    "30": z.number().int().min(0).max(500),
  }),
  topic: z.strictObject({
    xp: z.number().int().min(0).max(100),
    cap: z.number().int().min(0).max(20),
  }),
  like: z.strictObject({
    xp: z.number().int().min(0).max(50),
    cap: z.number().int().min(0).max(50),
  }),
  accepted: z.strictObject({
    xp: z.number().int().min(0).max(100),
    cap: z.number().int().min(0).max(20),
  }),
  dailyContributionCap: z.number().int().min(0).max(500),
  matureHours: z.number().int().min(1).max(168),
});

export const GrowthRepairSchema = z.strictObject({
  monthlyQuota: z.number().int().min(0).max(5),
  lookbackDays: z.number().int().min(1).max(30),
});

export const GrowthSectionSchema = z.strictObject({
  levels: GrowthLevelsArraySchema,
  events: GrowthEventsSchema,
  repair: GrowthRepairSchema,
  showLevel: z.boolean(),
  joinRanking: z.boolean(),
  rankRefreshMinutes: z.number().int().min(5).max(1440),
});
export type GrowthSection = z.infer<typeof GrowthSectionSchema>;

/** 12. taskSeeds 分区 */
export const TaskEventKeySchema = z.enum([
  "profile",
  "first_topic",
  "check_today",
  "save_today",
  "useful_answers",
  "days_30",
]);

export const TaskPeriodTypeSchema = z.enum(["once", "day", "lifetime"]);

export const TaskSeedItemSchema = z.strictObject({
  slug: SlugSchema,
  event: TaskEventKeySchema,
  type: TaskPeriodTypeSchema,
  target: z.number().int().min(1).max(365),
  xp: z.number().int().min(0).max(100),
  badgeSlug: SlugSchema.nullable(),
});

export const TaskSeedsSectionSchema = z.array(TaskSeedItemSchema).min(0).max(50);
export type TaskSeedsSection = z.infer<typeof TaskSeedsSectionSchema>;

/** 13. giveaways 分区（生产固定限制：entryCost=0, entriesPerUser=1） */
export const GiveawayEntryModeSchema = z.enum(["button", "comment", "phrase", "keyword"]);

export const GiveawaysSectionSchema = z.strictObject({
  minHostLevel: z.number().int().min(1).max(10),
  minHostDays: z.number().int().min(1).max(365),
  maxEntries: z.number().int().min(1).max(10_000),
  maxUnits: z.number().int().min(1).max(100),
  maxPrizeKinds: z.number().int().min(1).max(10),
  claimDays: z.number().int().min(1).max(30),
  maxReplacementRounds: z.number().int().min(0).max(2),
  entryCost: z.literal(0),
  entriesPerUser: z.literal(1),
  entryModes: z.array(GiveawayEntryModeSchema).min(1).max(4),
  defaultLinkedMode: GiveawayEntryModeSchema,
  minChars: z.number().int().min(1).max(200),
  allowOp: z.boolean(),
  resultVisibility: z.enum(["masked", "public_floor"]),
  requireExplicitConsent: z.literal(true),
});
export type GiveawaysSection = z.infer<typeof GiveawaysSectionSchema>;

/** 14. outbound 分区（生产固定限制：allowAutomaticRedirect=false） */
export const OutboundSectionSchema = z.strictObject({
  mode: z.literal("confirm"),
  allowAutomaticRedirect: z.literal(false),
  maxUrlBytes: z.number().int().min(256).max(2048),
  challengeSeconds: z.number().int().min(60).max(900),
  legacyRefSeconds: z.number().int().min(60).max(1800),
  reportRetentionDays: z.number().int().min(7).max(90),
});
export type OutboundSection = z.infer<typeof OutboundSectionSchema>;

/** 15. moderators 分区 */
export const ModeratorPermissionSchema = z.enum([
  "review",
  "lock",
  "report",
  "move",
  "pin",
  "feature",
  "resolve",
  "mute",
]);
export type ModeratorPermission = z.infer<typeof ModeratorPermissionSchema>;

export const ModeratorsSectionSchema = z.strictObject({
  defaultTermDays: z.number().int().min(7).max(365),
  invitationDays: z.number().int().min(1).max(30),
  basePermissions: z.array(z.enum(["review", "lock", "report"])).min(1).max(3),
  optionalPermissions: z.array(z.enum(["move", "pin", "feature", "resolve", "mute"])).max(5),
  muteHours: z.array(z.number().int().min(1).max(72)).min(1).max(10),
  maxPinDays: z.number().int().min(1).max(30),
});
export type ModeratorsSection = z.infer<typeof ModeratorsSectionSchema>;

/** 16. topicAuthor 分区 */
export const TopicAuthorSectionSchema = z.strictObject({
  maxUpdatesPerDay: z.number().int().min(1).max(10),
  maxUpdateChars: z.number().int().min(100).max(2000),
  maxRecommendations: z.number().int().min(0).max(3),
});
export type TopicAuthorSection = z.infer<typeof TopicAuthorSectionSchema>;

/** 全量站点配置对象 Schema */
export const AllSettingsSchema = z.strictObject({
  site: SiteSectionSchema,
  brand: BrandSectionSchema,
  registration: RegistrationSectionSchema,
  seed: SeedSectionSchema,
  features: FeaturesSectionSchema,
  community: CommunitySectionSchema,
  moderation: ModerationSectionSchema,
  seo: SeoSectionSchema,
  privacy: PrivacySectionSchema,
  mail: MailSectionSchema,
  growth: GrowthSectionSchema,
  taskSeeds: TaskSeedsSectionSchema,
  giveaways: GiveawaysSectionSchema,
  outbound: OutboundSectionSchema,
  moderators: ModeratorsSectionSchema,
  topicAuthor: TopicAuthorSectionSchema,
});
export type AllSettings = z.infer<typeof AllSettingsSchema>;

export const SETTINGS_SECTION_SCHEMAS = {
  site: SiteSectionSchema,
  brand: BrandSectionSchema,
  registration: RegistrationSectionSchema,
  seed: SeedSectionSchema,
  features: FeaturesSectionSchema,
  community: CommunitySectionSchema,
  moderation: ModerationSectionSchema,
  seo: SeoSectionSchema,
  privacy: PrivacySectionSchema,
  mail: MailSectionSchema,
  growth: GrowthSectionSchema,
  taskSeeds: TaskSeedsSectionSchema,
  giveaways: GiveawaysSectionSchema,
  outbound: OutboundSectionSchema,
  moderators: ModeratorsSectionSchema,
  topicAuthor: TopicAuthorSectionSchema,
} as const satisfies { [K in SettingsSection]: z.ZodType };

/** 回退请求字段（mode='revert'） */
export const RevertSettingsFieldsSchema = z.strictObject({
  revision: z.number().int().min(1),
});

/** 更新配置请求判别联合（按 section + mode 严格校验） */
export const UpdateSettingsRequestSchema = z.discriminatedUnion("section", [
  z.strictObject({ section: z.literal("site"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([SiteSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("brand"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([BrandSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("registration"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([RegistrationSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("seed"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([SeedSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("features"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([FeaturesSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("community"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([CommunitySectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("moderation"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([ModerationSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("seo"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([SeoSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("privacy"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([PrivacySectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("mail"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([MailSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("growth"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([GrowthSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("taskSeeds"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([TaskSeedsSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("giveaways"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([GiveawaysSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("outbound"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([OutboundSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("moderators"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([ModeratorsSectionSchema, RevertSettingsFieldsSchema]) }),
  z.strictObject({ section: z.literal("topicAuthor"), mode: SettingsModeSchema, reason: ReasonTextSchema, fields: z.union([TopicAuthorSectionSchema, RevertSettingsFieldsSchema]) }),
]);
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

/** 外部集成服务名枚举 */
export const IntegrationServiceSchema = z.enum([
  "smtp",
  "google",
  "github",
  "turnstile",
  "storage",
  "meilisearch",
]);
export type IntegrationService = z.infer<typeof IntegrationServiceSchema>;

/** SMTP 集成写入字段（password 仅写，空字符串/省略表示保留，clearPassword=true 表示显式清除） */
export const SmtpIntegrationFieldsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  host: z.string().trim().min(1).max(253).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  tlsMode: z.enum(["implicit_tls", "starttls"]).optional(),
  username: z.string().trim().max(254).optional(),
  password: z.string().max(512).optional(),
  clearPassword: z.boolean().optional(),
  fromName: z.string().trim().min(1).max(60).optional(),
  fromEmail: EmailInputSchema.optional(),
  replyTo: EmailInputSchema.nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
  ratePerMinute: z.number().int().min(1).max(600).optional(),
});

/** 通用外部集成更新（密钥只写，运行环境注入的供应商仅控制启停） */
export const IntegrationFieldsSchema = z.union([
  SmtpIntegrationFieldsSchema,
  z.strictObject({
    enabled: z.boolean(),
  }),
]);

export const UpdateIntegrationRequestSchema = z.strictObject({
  fields: IntegrationFieldsSchema,
  reason: ReasonTextSchema,
});

/** 集成脱敏响应 DTO（绝不包含密钥、密码、envelope、token） */
export const IntegrationStatusSchema = z.strictObject({
  service: IntegrationServiceSchema,
  enabled: z.boolean(),
  configured: z.boolean(),
  lastCheckedAt: IsoDateTimeSchema.nullable(),
  errorCode: z.string().max(64).nullable(),
  host: z.string().max(253).optional(),
  port: z.number().int().optional(),
  tlsMode: z.enum(["implicit_tls", "starttls"]).optional(),
  fromName: z.string().max(60).optional(),
  fromEmail: EmailInputSchema.optional(),
});
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

export const SettingsDiffEntrySchema = z.strictObject({
  field: z.string().min(1).max(128),
  before: z.string().max(200),
  after: z.string().max(200),
});

export const SettingsRevisionRecordSchema = z.strictObject({
  section: SettingsSectionSchema,
  revision: z.number().int().min(0),
  version: z.number().int().min(0),
  state: z.enum(["default", "draft", "published", "archived"]),
  values: z.union([
    SiteSectionSchema,
    BrandSectionSchema,
    RegistrationSectionSchema,
    SeedSectionSchema,
    FeaturesSectionSchema,
    CommunitySectionSchema,
    ModerationSectionSchema,
    SeoSectionSchema,
    PrivacySectionSchema,
    MailSectionSchema,
    GrowthSectionSchema,
    TaskSeedsSectionSchema,
    GiveawaysSectionSchema,
    OutboundSectionSchema,
    ModeratorsSectionSchema,
    TopicAuthorSectionSchema,
  ]),
  updatedAt: IsoDateTimeSchema.nullable(),
  diffPreview: z.array(SettingsDiffEntrySchema).max(50).optional(),
  fallbackFromRevision: z.number().int().min(1).optional(),
});
export type SettingsRevisionRecord = z.infer<typeof SettingsRevisionRecordSchema>;

export const GetSettingsQuerySchema = z.strictObject({
  section: SettingsSectionSchema,
});
