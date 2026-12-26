import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AppError } from "@/lib/http/errors";

/**
 * mail/catalog.json 中全部 41 个业务邮件场景的封闭枚举。
 * 严禁使用枚举外的自由字符串模板 ID。
 */
export const MAIL_TEMPLATE_IDS = [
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
] as const;

export type MailTemplateId = (typeof MAIL_TEMPLATE_IDS)[number];

export const MailTemplateIdSchema = z.enum(MAIL_TEMPLATE_IDS);

export type MailPreferenceCategory =
  | "necessary"
  | "reply"
  | "mention"
  | "accepted"
  | "featured"
  | "subscribed"
  | "digest"
  | "growth"
  | "giveaway"
  | "moderationUpdates";

/**
 * 每类邮件模板对应的退订/偏好分类（对齐 docs/10-mail.md）。
 * necessary 表示必要安全/治理/管理邮件，不受营销或选订退订影响。
 */
export const MAIL_TEMPLATE_CATEGORY: Record<MailTemplateId, MailPreferenceCategory> = {
  site_claim: "necessary",
  verify_email: "necessary",
  existing_login: "necessary",
  reset_password: "necessary",
  provider_hint: "necessary",
  setup_password: "necessary",
  change_email: "necessary",
  change_warning: "necessary",
  security_changed: "necessary",
  welcome: "necessary",
  welcome_seed: "necessary",
  invite_sent: "necessary",
  waitlist_verify: "necessary",
  waitlist_approved: "necessary",
  waitlist_declined: "necessary",
  notification_reply: "reply",
  notification_mention: "mention",
  notification_accepted: "accepted",
  notification_featured: "featured",
  notification_subscribed: "subscribed",
  digest: "digest",
  moderation_notice: "necessary",
  appeal_result: "necessary",
  invite_penalty_warning: "necessary",
  export_ready: "necessary",
  closure: "necessary",
  legal_update: "necessary",
  system_upgrade_report: "necessary",
  smtp_test: "necessary",
  level_up: "growth",
  task_ready: "growth",
  giveaway_review: "giveaway",
  giveaway_cancelled: "giveaway",
  award_offer: "giveaway",
  award_reminder: "giveaway",
  award_delivery: "giveaway",
  moderator_invite: "necessary",
  moderator_scope_changed: "necessary",
  topic_request_result: "moderationUpdates",
  entry_status: "giveaway",
  topic_permission: "giveaway",
};

const MailCatalogEntrySchema = z.strictObject({
  event: z.string().min(1),
  subject: z.string().min(1),
  body: z.string().min(1),
  cta: z.string().min(1),
  path: z.string().min(1).startsWith("/"),
  variables: z.array(z.string().min(1)),
  optional: z.boolean(),
});

export type MailCatalogEntry = z.infer<typeof MailCatalogEntrySchema>;
export type MailCatalog = Record<MailTemplateId, MailCatalogEntry>;

export interface LoadedMailAssets {
  catalog: MailCatalog;
  layoutHtml: string;
  layoutText: string;
}

const cachedByRoot = new Map<string, LoadedMailAssets>();

export function isMailTemplateId(value: string): value is MailTemplateId {
  return (MAIL_TEMPLATE_IDS as readonly string[]).includes(value);
}

/**
 * 加载并校验 mail/catalog.json、mail/layout.html、mail/layout.txt。
 * 强制校验 catalog 键集合与封闭枚举 MAIL_TEMPLATE_IDS 完全一致（41 项）。
 */
export function loadMailAssets(repoRoot: string = process.cwd()): LoadedMailAssets {
  const resolvedRoot = path.resolve(repoRoot);
  const hit = cachedByRoot.get(resolvedRoot);
  if (hit) return hit;

  const mailDir = path.join(resolvedRoot, "mail");
  const rawCatalog = JSON.parse(
    fs.readFileSync(path.join(mailDir, "catalog.json"), "utf8"),
  ) as Record<string, unknown>;

  const catalogKeys = Object.keys(rawCatalog).sort();
  const enumKeys = [...MAIL_TEMPLATE_IDS].sort();
  if (
    catalogKeys.length !== enumKeys.length ||
    catalogKeys.some((key, idx) => key !== enumKeys[idx])
  ) {
    throw new AppError("INTERNAL_ERROR", {
      message: `mail/catalog.json 键集合与封闭枚举不一致（expected=${enumKeys.length}, actual=${catalogKeys.length}）`,
    });
  }

  const catalog = {} as MailCatalog;
  for (const id of MAIL_TEMPLATE_IDS) {
    const parsed = MailCatalogEntrySchema.safeParse(rawCatalog[id]);
    if (!parsed.success) {
      throw new AppError("INTERNAL_ERROR", {
        message: `邮件模板 ${id} 格式校验失败`,
        details: { template: id },
      });
    }
    catalog[id] = parsed.data;
  }

  const layoutHtml = fs.readFileSync(path.join(mailDir, "layout.html"), "utf8");
  const layoutText = fs.readFileSync(path.join(mailDir, "layout.txt"), "utf8");

  const loaded: LoadedMailAssets = { catalog, layoutHtml, layoutText };
  cachedByRoot.set(resolvedRoot, loaded);
  return loaded;
}

export function getMailTemplate(
  templateId: MailTemplateId,
  repoRoot: string = process.cwd(),
): MailCatalogEntry {
  if (!isMailTemplateId(templateId)) {
    throw new AppError("VALIDATION_ERROR", {
      message: `未知邮件模板: ${String(templateId)}`,
    });
  }
  return loadMailAssets(repoRoot).catalog[templateId];
}

export function clearMailAssetsCache(): void {
  cachedByRoot.clear();
}
