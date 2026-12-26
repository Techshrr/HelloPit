import { z } from "zod";
import {
  DecimalIdSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  ReasonTextSchema,
  SafeLocalPathSchema,
  SlugSchema,
} from "./common";

export const GiveawayStateSchema = z.enum([
  "draft",
  "submitted",
  "rejected",
  "scheduled",
  "open",
  "paused",
  "frozen",
  "drawn",
  "fulfilling",
  "closed",
  "cancelled",
]);
export type GiveawayState = z.infer<typeof GiveawayStateSchema>;

export const ResultVisibilitySchema = z.enum(["masked", "public_floor"]);

/**
 * EntryPolicy 判别联合（严格对应 openapi.json EntryPolicy oneOf 与 docs/22, 23）。
 * 禁止跨模式混传字段。
 */
export const EntryPolicySchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("button"),
    allowOp: z.boolean(),
    resultVisibility: ResultVisibilitySchema,
  }),
  z.strictObject({
    mode: z.literal("comment"),
    minChars: z.number().int().min(1).max(200),
    allowOp: z.boolean(),
    resultVisibility: ResultVisibilitySchema,
  }),
  z.strictObject({
    mode: z.literal("phrase"),
    phrase: z.string().trim().min(2).max(64),
    allowOp: z.boolean(),
    resultVisibility: ResultVisibilitySchema,
  }),
  z.strictObject({
    mode: z.literal("keyword"),
    keywords: z
      .array(z.string().trim().min(1).max(32))
      .min(1)
      .max(5)
      .refine(
        (items) => new Set(items.map((s) => s.toLowerCase())).size === items.length,
        "关键词不能重复",
      ),
    match: z.enum(["any", "all"]),
    minChars: z.number().int().min(1).max(200),
    allowOp: z.boolean(),
    resultVisibility: ResultVisibilitySchema,
  }),
]);
export type EntryPolicy = z.infer<typeof EntryPolicySchema>;

export const GiveawayEligibilitySchema = z.strictObject({
  minLevel: z.number().int().min(1).max(10).default(1),
  minAccountDays: z.number().int().min(0).max(3650).default(0),
  regions: z.array(z.string().trim().min(2).max(32)).max(50).optional(),
  ageNotice: z.string().trim().max(200).optional(),
});

export const GiveawayPrizeItemSchema = z
  .strictObject({
    kind: z.enum(["badge", "code", "physical"]),
    label: z.string().trim().min(1).max(80),
    quantity: z.number().int().min(1).max(100),
    description: z.string().trim().max(300).optional(),
    badgeSlug: SlugSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === "badge" && !val.badgeSlug) {
      ctx.addIssue({
        code: "custom",
        path: ["badgeSlug"],
        message: "徽章奖品必须指定 badgeSlug",
      });
    }
    if (val.kind !== "badge" && val.badgeSlug) {
      ctx.addIssue({
        code: "custom",
        path: ["badgeSlug"],
        message: "仅徽章奖品允许指定 badgeSlug",
      });
    }
  });

/** 创建/更新活动完整 fields（PATCH 仍需完整提交并带 If-Match）。 */
export const ActivityFieldsSchema = z
  .strictObject({
    title: z.string().trim().min(5).max(100),
    description: z.string().trim().min(10).max(10_000),
    topicId: DecimalIdSchema.optional(),
    startsAt: IsoDateTimeSchema,
    closesAt: IsoDateTimeSchema,
    drawAt: IsoDateTimeSchema,
    limit: z.number().int().min(1).max(10_000),
    minimum: z.number().int().min(1).max(10_000),
    eligibility: GiveawayEligibilitySchema,
    prizes: z.array(GiveawayPrizeItemSchema).min(1).max(10),
    contact: z.string().trim().min(2).max(200),
    rulesText: z.string().trim().min(10).max(5000),
    entryPolicy: EntryPolicySchema,
  })
  .superRefine((val, ctx) => {
    if (val.entryPolicy.mode !== "button" && !val.topicId) {
      ctx.addIssue({
        code: "custom",
        path: ["topicId"],
        message: "评论类报名模式必须关联 topicId",
      });
    }
    const totalUnits = val.prizes.reduce((acc, p) => acc + p.quantity, 0);
    if (totalUnits > 100) {
      ctx.addIssue({
        code: "custom",
        path: ["prizes"],
        message: "奖品总份数不能超过 100 份",
      });
    }
    if (val.minimum > val.limit) {
      ctx.addIssue({
        code: "custom",
        path: ["minimum"],
        message: "最低参与人数不能高于上限",
      });
    }
    const start = Date.parse(val.startsAt);
    const close = Date.parse(val.closesAt);
    const draw = Date.parse(val.drawAt);
    if (!(start < close && close <= draw)) {
      ctx.addIssue({
        code: "custom",
        path: ["closesAt"],
        message: "时间须满足 startsAt < closesAt <= drawAt",
      });
    }
  });
export type ActivityFields = z.infer<typeof ActivityFieldsSchema>;

export const GiveawayWriteRequestSchema = z.strictObject({
  fields: ActivityFieldsSchema,
});

/** 公开活动 DTO（严禁包含密文、兑换码或库存内部键）。 */
export const GiveawayPublicPrizeSchema = z.strictObject({
  kind: z.enum(["badge", "code", "physical"]),
  label: z.string().min(1).max(80),
  quantity: z.number().int().min(1).max(100),
  description: z.string().max(300).optional(),
  badgeSlug: SlugSchema.optional(),
});

export const GiveawaySchema = z.strictObject({
  id: DecimalIdSchema,
  state: GiveawayStateSchema,
  title: z.string().min(1).max(100),
  description: z.string().optional(),
  official: z.boolean().optional(),
  topicId: DecimalIdSchema.nullable().optional(),
  startsAt: IsoDateTimeSchema.optional(),
  closesAt: IsoDateTimeSchema.optional(),
  drawAt: IsoDateTimeSchema.optional(),
  rulesRevision: z.number().int().min(1).optional(),
  entryCount: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(10_000).optional(),
  minimum: z.number().int().min(1).max(10_000).optional(),
  entryPolicy: EntryPolicySchema.optional(),
  prizes: z.array(GiveawayPublicPrizeSchema).max(10).optional(),
  version: z.number().int().min(0).optional(),
});
export type GiveawayDto = z.infer<typeof GiveawaySchema>;

export const EntrySchema = z.strictObject({
  ticket: z.string().min(1).max(64),
  state: z.string().min(1).max(32),
  enteredAt: IsoDateTimeSchema,
});
export type EntryDto = z.infer<typeof EntrySchema>;

export const AwardSchema = z.strictObject({
  id: DecimalIdSchema,
  status: z.enum(["offered", "claimed", "delivered", "declined", "expired", "unclaimed"]),
  round: z.number().int().min(1).max(3).optional(),
  label: z.string().max(80).optional(),
  expiresAt: IsoDateTimeSchema.optional(),
  trackingNumber: z.string().max(64).optional(),
  carrier: z.string().max(64).optional(),
});
export type AwardDto = z.infer<typeof AwardSchema>;

export const SecretSchema = z.strictObject({
  code: z.string().min(1).max(512),
});
export type SecretDto = z.infer<typeof SecretSchema>;

export const GiveawaysListQuerySchema = z.strictObject({
  state: GiveawayStateSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const AccountGiveawaysQuerySchema = z.strictObject({
  tab: z.enum(["entered", "hosted", "awards"]).optional(),
  page: PageNumberSchema.optional(),
});

export const AddGiveawayStockRequestSchema = z.strictObject({
  codes: z.array(z.string().trim().min(1).max(256)).min(1).max(100),
});

export const EnterGiveawayRequestSchema = z.strictObject({
  rulesRevision: z.number().int().min(1),
  accept: z.literal(true),
  eligible: z.literal(true),
});

export const ShippingAddressSchema = z.strictObject({
  recipient: z.string().trim().min(1).max(60),
  phone: z.string().trim().min(5).max(32),
  region: z.string().trim().min(2).max(100),
  postalCode: z.string().trim().min(2).max(20),
  addressLine: z.string().trim().min(4).max(200),
});

export const ClaimAwardRequestSchema = z.strictObject({
  address: ShippingAddressSchema.optional(),
});

export const DeclineAwardRequestSchema = z.strictObject({
  confirm: z.literal(true),
});

export const ReviewGiveawayRequestSchema = z.strictObject({
  decision: z.enum(["approve", "return", "pause", "resume", "cancel"]),
  reason: ReasonTextSchema,
});

export const DeliverAwardPayloadSchema = z.strictObject({
  carrier: z.string().trim().min(1).max(64),
  tracking: z.string().trim().min(1).max(64),
});

export const DeliverAwardRequestSchema = z.strictObject({
  payload: DeliverAwardPayloadSchema,
  reason: ReasonTextSchema,
});

export const PublicGiveawayResultRowSchema = z.strictObject({
  maskedTicket: z.string().min(1).max(64),
  maskedName: z.string().min(1).max(40).optional(),
  label: z.string().min(1).max(80),
  round: z.number().int().min(1).max(3),
  status: z.string().min(1).max(32),
  floor: z.number().int().min(1).optional(),
  sourceUrl: SafeLocalPathSchema.optional(),
  drawnAt: IsoDateTimeSchema.optional(),
});
