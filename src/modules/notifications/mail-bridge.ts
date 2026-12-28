import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { logger } from "@/lib/logger";
import {
  MAIL_TEMPLATE_CATEGORY,
  type MailTemplateId,
} from "@/modules/mail/catalog";
import { enqueueMailJob } from "@/modules/mail/queue";
import type { MailVariables } from "@/modules/mail/render";
import { isTemplateAllowedByPrefs } from "@/modules/mail/unsubscribe";

const DEFAULT_MAIL_TTL_MS = 24 * 60 * 60 * 1000;

interface SiteMailMeta {
  siteName: string;
  contactEmail: string;
  timezone: string;
  appUrl: string;
}

async function resolveSiteMailMeta(
  db: Pick<Pool | PoolClient, "query">,
  explicitAppUrl?: string,
): Promise<SiteMailMeta> {
  let siteName = "OpenForum";
  let contactEmail = "no-reply@openforum.local";
  let timezone = process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai";

  try {
    const res = await db.query<{ value: unknown }>(
      `SELECT "value"
       FROM "settings"
       WHERE "config_key" = 'site' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    const val = res.rows[0]?.value;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      if (typeof obj.name === "string" && obj.name.trim()) siteName = obj.name.trim();
      if (typeof obj.contactEmail === "string" && obj.contactEmail.trim()) {
        contactEmail = obj.contactEmail.trim();
      }
      if (typeof obj.timezone === "string" && obj.timezone.trim()) {
        timezone = obj.timezone.trim();
      }
    }
  } catch {
    // 回退默认值
  }

  const appUrl = (
    explicitAppUrl?.trim() ||
    process.env.APP_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");

  return { siteName, contactEmail, timezone, appUrl };
}

export interface EnqueueDomainMailJobInput {
  userId: string;
  template: MailTemplateId;
  eventKey: string;
  variables?: MailVariables;
  appUrl?: string;
  ttlMs?: number;
  client?: PoolClient;
}

export interface EnqueueDomainMailJobResult {
  queued: boolean;
  skippedReason?: "user_missing" | "user_erased" | "pref_disabled" | "no_email" | "error";
  jobId?: string;
  deduplicated?: boolean;
}

/**
 * 业务域统一邮件入队桥接：
 * - 强制模板（necessary）始终入队；
 * - 可选模板严格按 `users.mail_prefs` 与 `isTemplateAllowedByPrefs` 抑制；
 * - 按 `eventKey` 幂等去重；
 * - 非致命设计：发信入队失败只记结构化警告日志，不回滚主业务事务（使用独立连接池或 SAVEPOINT）。
 */
export async function enqueueDomainMailJob(
  input: EnqueueDomainMailJobInput,
): Promise<EnqueueDomainMailJobResult> {
  const pool = getAppPool();
  const db: Pick<Pool | PoolClient, "query"> = input.client ?? pool;
  const savepointName = input.client ? `sp_mail_${Math.random().toString(36).slice(2, 10)}` : null;

  try {
    if (input.client && savepointName) {
      await input.client.query(`SAVEPOINT ${savepointName}`);
    }

    const userRes = await db.query<{
      email: string | null;
      status: string;
      mail_prefs: Record<string, unknown> | null;
    }>(
      `SELECT "email", "status", "mail_prefs"
       FROM "users"
       WHERE "id" = $1`,
      [input.userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      if (input.client && savepointName) {
        await input.client.query(`RELEASE SAVEPOINT ${savepointName}`);
      }
      return { queued: false, skippedReason: "user_missing" };
    }
    if (user.status === "erased") {
      if (input.client && savepointName) {
        await input.client.query(`RELEASE SAVEPOINT ${savepointName}`);
      }
      return { queued: false, skippedReason: "user_erased" };
    }
    if (!user.email || !user.email.includes("@")) {
      if (input.client && savepointName) {
        await input.client.query(`RELEASE SAVEPOINT ${savepointName}`);
      }
      return { queued: false, skippedReason: "no_email" };
    }

    const category = MAIL_TEMPLATE_CATEGORY[input.template];
    if (category !== "necessary" && !isTemplateAllowedByPrefs(input.template, user.mail_prefs)) {
      if (input.client && savepointName) {
        await input.client.query(`RELEASE SAVEPOINT ${savepointName}`);
      }
      return { queued: false, skippedReason: "pref_disabled" };
    }

    const meta = await resolveSiteMailMeta(db, input.appUrl);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? DEFAULT_MAIL_TTL_MS));

    const result = await enqueueMailJob(db, {
      eventKey: input.eventKey,
      template: input.template,
      expiresAt,
      nextAt: now,
      payload: {
        userId: input.userId,
        to: user.email,
        template: input.template,
        variables: input.variables ?? {},
        siteName: meta.siteName,
        contactEmail: meta.contactEmail,
        appUrl: meta.appUrl,
        timezone: meta.timezone,
        preferencesUrl: `${meta.appUrl}/settings/notifications`,
      },
    });

    if (input.client && savepointName) {
      await input.client.query(`RELEASE SAVEPOINT ${savepointName}`);
    }

    return {
      queued: true,
      jobId: result.id,
      deduplicated: result.deduplicated,
    };
  } catch (err) {
    if (input.client && savepointName) {
      await input.client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => {});
      await input.client.query(`RELEASE SAVEPOINT ${savepointName}`).catch(() => {});
    }
    logger.warn("mail.domain_enqueue_failed", {
      template: input.template,
      eventKey: input.eventKey,
      userId: input.userId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { queued: false, skippedReason: "error" };
  }
}
