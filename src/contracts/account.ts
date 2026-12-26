import { z } from "zod";
import {
  AvatarFrameKeySchema,
  DecimalIdListSchema,
  DecimalIdSchema,
  EmailInputSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  SafeLocalPathSchema,
  SlugSchema,
  TrustedIconSchema,
  UsernameSchema,
} from "./common";

export const MailPreferenceFrequencySchema = z.enum(["off", "instant", "daily"]);
export const BinaryMailPreferenceSchema = z.enum(["off", "instant"]);

/** profile.prefs（严格对齐 docs/13, 20, 23，无任意键值）。 */
export const ProfilePrefsSchema = z.strictObject({
  reply: MailPreferenceFrequencySchema.optional(),
  mention: MailPreferenceFrequencySchema.optional(),
  accepted: MailPreferenceFrequencySchema.optional(),
  featured: MailPreferenceFrequencySchema.optional(),
  subscribed: MailPreferenceFrequencySchema.optional(),
  growth: BinaryMailPreferenceSchema.optional(),
  giveaway: BinaryMailPreferenceSchema.optional(),
  moderationUpdates: BinaryMailPreferenceSchema.optional(),
});
export type ProfilePrefs = z.infer<typeof ProfilePrefsSchema>;

/** 隐私可选服务偏好（PUT /preferences）。 */
export const ServiceChoicesSchema = z.strictObject({
  identityPrompt: z.boolean(),
  telemetry: z.boolean(),
  analytics: z.boolean(),
});
export type ServiceChoices = z.infer<typeof ServiceChoicesSchema>;

export const ProfileGrowthPublicSchema = z.strictObject({
  level: z.number().int().min(1),
  levelName: z.string().min(1).max(32),
  frame: AvatarFrameKeySchema.nullable().optional(),
  signature: z.string().max(80).nullable().optional(),
  pinnedTopicIds: z.array(DecimalIdSchema).max(5).optional(),
});

export const BadgeChipSchema = z.strictObject({
  slug: SlugSchema,
  name: z.string().min(1).max(32),
  icon: TrustedIconSchema,
  color: z.string().max(32),
});

export const PublicScopeChipSchema = z.strictObject({
  categoryId: DecimalIdSchema,
  categoryName: z.string().min(1).max(60),
  categorySlug: SlugSchema,
});

export const ProfileSchema = z.strictObject({
  id: DecimalIdSchema,
  username: UsernameSchema,
  displayName: z.string().min(1).max(40),
  bio: z.string().max(500).nullable().optional(),
  avatarUrl: SafeLocalPathSchema.nullable().optional(),
  role: z.enum(["user", "moderator", "admin", "owner"]).optional(),
  badges: z.array(BadgeChipSchema).max(12).optional(),
  growth: ProfileGrowthPublicSchema.optional(),
  moderatedCategories: z.array(PublicScopeChipSchema).max(20).optional(),
  prefs: ProfilePrefsSchema.optional(),
  joinedAt: IsoDateTimeSchema.optional(),
  version: z.number().int().min(0).optional(),
});
export type ProfileDto = z.infer<typeof ProfileSchema>;

export const UserProfileParamsSchema = z.strictObject({
  username: UsernameSchema,
});

export const UserProfileQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  tab: z.enum(["topics", "comments", "badges", "giveaways"]).optional(),
});

export const UpdateProfileRequestSchema = z
  .strictObject({
    displayName: z.string().trim().min(1).max(40).optional(),
    bio: z.string().trim().max(500).nullable().optional(),
    avatarId: DecimalIdSchema.nullable().optional(),
    prefs: ProfilePrefsSchema.optional(),
    signature: z.string().trim().max(80).nullable().optional(),
    pinnedTopicIds: z.array(DecimalIdSchema).max(5).optional(),
    frame: AvatarFrameKeySchema.nullable().optional(),
  })
  .refine(
    (v) => Object.values(v).some((item) => item !== undefined),
    "PATCH 至少提供一个可更新字段",
  );

export const FollowTargetTypeSchema = z.enum([
  "topic",
  "comment",
  "category",
  "tag",
]);

export const UpdateFollowingRequestSchema = z.strictObject({
  targetType: FollowTargetTypeSchema,
  targetId: DecimalIdSchema,
  enabled: z.boolean(),
});

export const UpdateBlocksRequestSchema = z.strictObject({
  userId: DecimalIdSchema,
  enabled: z.boolean(),
});

export const AccountPostsQuerySchema = z.strictObject({
  status: z
    .enum([
      "published",
      "pending_review",
      "rejected",
      "hidden",
      "withdrawn",
      "pending_requests",
      "solved",
    ])
    .optional(),
  page: PageNumberSchema.optional(),
});

export const NotificationsQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  unread: z.coerce.boolean().optional(),
});

export const NotificationItemSchema = z.strictObject({
  id: DecimalIdSchema,
  kind: z.string().min(1).max(64),
  title: z.string().max(120).optional(),
  link: SafeLocalPathSchema,
  readAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});

export const ReadNotificationsRequestSchema = z
  .strictObject({
    ids: DecimalIdListSchema.optional(),
    throughId: DecimalIdSchema.optional(),
  })
  .refine(
    (v) => Boolean((v.ids && v.ids.length > 0) || v.throughId),
    "需提供 ids 或 throughId",
  );

export const MailUnsubscribeRequestSchema = z.strictObject({
  token: z.string().trim().min(16).max(512),
});

export const DeleteAccountRequestSchema = z.strictObject({
  username: UsernameSchema,
  confirm: z.literal(true),
});

export const CancelDeleteAccountRequestSchema = z.strictObject({
  token: z.string().trim().min(16).max(512),
  proof: z.string().trim().min(1).max(256),
});

export const DocumentSchema = z.strictObject({
  id: DecimalIdSchema,
  slug: SlugSchema,
  locale: z.enum(["zh-CN", "en"]),
  revision: z.number().int().min(1),
  html: z.string(),
  effectiveAt: IsoDateTimeSchema.nullable().optional(),
  mandatory: z.boolean().optional(),
});
export type DocumentDto = z.infer<typeof DocumentSchema>;

export const LegalParamsSchema = z.strictObject({
  slug: z.enum([
    "terms",
    "privacy",
    "guidelines",
    "cookies",
    "disclaimer",
    "dmca",
    "about",
  ]),
});

export const LegalQuerySchema = z.strictObject({
  locale: z.enum(["zh-CN", "en"]).optional(),
  revision: z.coerce.number().int().min(1).optional(),
});

export const LegalConsentRequestSchema = z.strictObject({
  policyIds: DecimalIdListSchema.min(1),
  policyRevision: z.number().int().min(1),
  accept: z.literal(true),
  privacyRead: z.literal(true),
});

export const UpdatePreferencesRequestSchema = z.strictObject({
  choices: ServiceChoicesSchema,
  revision: z.number().int().min(0),
});

export const InviteSchema = z.strictObject({
  id: DecimalIdSchema,
  code: z.string().min(4).max(64).optional(),
  status: z.enum(["active", "used", "revoked", "expired"]),
  maxUses: z.number().int().min(1).max(100),
  usedCount: z.number().int().min(0),
  expiresAt: IsoDateTimeSchema,
});
export type InviteDto = z.infer<typeof InviteSchema>;

export const ValidateInviteRequestSchema = z.strictObject({
  code: z.string().trim().min(4).max(64),
});

export const CreateMyInviteRequestSchema = z.strictObject({
  email: EmailInputSchema.optional(),
});

export const WaitlistRequestSchema = z.strictObject({
  email: EmailInputSchema,
  reason: z.string().trim().min(10).max(500),
});
