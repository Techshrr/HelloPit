import { z } from "zod";
import {
  DateKeySchema,
  DecimalIdSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  ReasonTextSchema,
} from "./common";

export const DomainPolicyActionSchema = z.enum(["deny", "warn", "confirm"]);
export type DomainPolicyAction = z.infer<typeof DomainPolicyActionSchema>;

export const OutboundReportReasonSchema = z.enum([
  "phishing",
  "download",
  "spam",
  "false_positive",
]);

export const OutboundRefParamsSchema = z.strictObject({
  ref: z.string().trim().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/),
});

export const ReportOutboundRequestSchema = z.strictObject({
  reason: OutboundReportReasonSchema,
  detail: z.string().trim().max(500).optional(),
});

/** 纯主机名验证（禁止协议、路径、端口、通配符）。 */
export const HostNameSchema = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .refine(
    (h) =>
      !h.includes("://") &&
      !h.includes("/") &&
      !h.includes("?") &&
      !h.includes("#") &&
      !h.includes("*") &&
      !h.includes(":") &&
      h.includes("."),
    "host 必须为纯主机名（不含协议、路径、端口或通配符）",
  );

export const AdminLinksQuerySchema = z.strictObject({
  action: DomainPolicyActionSchema.optional(),
  page: PageNumberSchema.optional(),
});

export const CreateDomainRuleRequestSchema = z.strictObject({
  host: HostNameSchema,
  includeSubdomains: z.boolean(),
  action: DomainPolicyActionSchema,
  reason: ReasonTextSchema,
  expiresAt: IsoDateTimeSchema.nullable().optional(),
});

export const UpdateDomainRuleRequestSchema = z
  .strictObject({
    action: DomainPolicyActionSchema.optional(),
    enabled: z.boolean().optional(),
    expiresAt: IsoDateTimeSchema.nullable().optional(),
    reason: ReasonTextSchema,
  })
  .refine(
    (v) => v.action !== undefined || v.enabled !== undefined || v.expiresAt !== undefined,
    "PATCH 至少修改 action、enabled 或 expiresAt 中的一项",
  );

export const RevertDomainRuleRequestSchema = z.strictObject({
  revision: z.number().int().min(1),
  reason: ReasonTextSchema,
});

export const InspectOutboundRequestSchema = z.strictObject({
  url: z.string().min(1).max(2048),
});

/** 模拟判定响应 DTO（绝不回显原始 URL）。 */
export const VerdictSchema = z.strictObject({
  hostAscii: z.string().max(253).optional(),
  hostUnicode: z.string().max(253).optional(),
  decision: z.enum(["invalid", "expired", "deny", "warn", "confirm"]),
  reason: z.string().min(1).max(200),
  revision: z.number().int().min(0),
});
export type VerdictDto = z.infer<typeof VerdictSchema>;

export const LinkReportsQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
  status: z.enum(["open", "reviewing", "resolved", "dismissed"]).optional(),
});

export const LinkStatsQuerySchema = z.strictObject({
  from: DateKeySchema,
  to: DateKeySchema,
});

export const LinkStatsRowSchema = z.strictObject({
  day: DateKeySchema,
  decision: z.enum(["invalid", "expired", "deny", "warn", "confirm"]),
  total: z.number().int().min(0),
});

export const DomainRuleRowSchema = z.strictObject({
  id: DecimalIdSchema,
  hostAscii: z.string().max(253),
  includeSubdomains: z.boolean(),
  action: DomainPolicyActionSchema,
  revision: z.number().int().min(1),
  status: z.enum(["active", "disabled", "expired"]),
  reason: z.string().max(500),
  expiresAt: IsoDateTimeSchema.nullable(),
});
