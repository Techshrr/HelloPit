import { getAppPool } from "@/db/client";
import { decryptEnvelope } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import {
  isTemplateAllowedByPrefs,
  maskRecipientEmail,
  renderMailTemplate,
  type MailJobSealedPayload,
  type MailJobStatus,
  type MailTemplateId,
  type MailVariables,
} from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";
import { normalizePage, withPgTransaction, writeAdminAudit } from "./guard";

export interface AdminMailLogItemDto {
  id: string;
  template: string;
  status: MailJobStatus;
  attempts: number;
  messageId: string;
  maskedRecipient: string;
  errorClass: string | null;
  sentAt: string | null;
  nextAt: string | null;
  createdAt: string;
}

/**
 * 投递日志检索（GET /api/admin/mail/logs）：
 * - 严格脱敏，绝不返回 sealed_payload、明文邮箱或安全令牌
 */
export async function listAdminMailLogs(params: {
  actor: AuthActor;
  status?: MailJobStatus;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminMailLogItemDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE mj."status" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "mail_jobs" mj ${whereSql}`, values),
    pool.query<{
      id: string;
      template: string;
      status: MailJobStatus;
      attempts: number;
      message_id: string;
      masked_recipient: string | null;
      error_class: string | null;
      sent_at: Date | null;
      next_at: Date | null;
      created_at: Date;
    }>(
      `SELECT
         mj."id"::text,
         mj."template",
         mj."status",
         mj."attempts",
         mj."message_id",
         ll."masked_recipient",
         ll."error_class",
         ll."sent_at",
         mj."next_at",
         mj."created_at"
       FROM "mail_jobs" mj
       LEFT JOIN LATERAL (
         SELECT "masked_recipient", "error_class", "sent_at"
         FROM "mail_logs"
         WHERE "job_id" = mj."id"
         ORDER BY "attempt" DESC, "id" DESC
         LIMIT 1
       ) ll ON true
       ${whereSql}
       ORDER BY mj."created_at" DESC, mj."id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminMailLogItemDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    template: r.template,
    status: r.status,
    attempts: r.attempts,
    messageId: r.message_id,
    maskedRecipient: r.masked_recipient ?? "***",
    errorClass: r.error_class,
    sentAt: r.sent_at ? r.sent_at.toISOString() : null,
    nextAt: r.next_at ? r.next_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));

  return { items, page, pageSize, hasMore, total };
}

/**
 * 构建 41 个封闭枚举模板的安全虚构预览变量（使用 example.invalid 域名，绝不含真实凭据或用户数据）。
 */
export function buildFakePreviewVariables(now: Date = new Date()): MailVariables {
  const future7d = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const future14d = new Date(now.getTime() + 14 * 86_400_000).toISOString();
  return {
    token: "PREVIEW_TOKEN_EXAMPLE_ONLY",
    time: now.toISOString(),
    action: "启用二步验证（示例）",
    siteName: "OpenForum 示例站点",
    username: "demo_member",
    badge: "种子成员",
    inviter: "alice_demo",
    expiresAt: future7d,
    code: "DEMO-INVITE-0001",
    actor: "bob_demo",
    title: "示例主题：社区本地部署指南",
    id: "42",
    page: "1",
    floor: "3",
    count: "5",
    decision: "维持原决定（示例）",
    effectiveDate: future14d,
    slug: "terms",
    version: "v1.2.0",
    result: "成功（示例）",
    level: "3",
  };
}

/**
 * 邮件模板虚拟数据预览（POST /api/admin/mail/preview）：
 * - 仅接受 41 个封闭枚举模板 ID
 * - 使用 example.invalid 域与当前站名渲染双格式（HTML 转义 + 纯文本）
 */
export async function previewAdminMailTemplate(params: {
  actor: AuthActor;
  template: MailTemplateId;
}): Promise<{
  html: string;
  text: string;
  subject: string;
  url: string;
  optional: boolean;
  category: string;
  toc: Array<{ level: number; text: string; slug: string }>;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const siteCfg = await new SiteSettingsService(new PgSiteRepository(getAppPool())).getEffectiveSection("site");

  const rendered = renderMailTemplate({
    template: params.template,
    variables: buildFakePreviewVariables(),
    appUrl: "https://example.invalid",
    siteName: siteCfg.values.name,
    contactEmail: siteCfg.values.contactEmail || "support@example.invalid",
    timezone: siteCfg.values.timezone,
  });

  return {
    html: rendered.html,
    text: rendered.text,
    subject: rendered.subject,
    url: rendered.url,
    optional: rendered.optional,
    category: rendered.category,
    toc: [],
  };
}

/**
 * 受控邮件队列重试（POST /api/admin/mail/[id]/retry）：
 * - 严守抑制名单与用户最新 mail_prefs（退订后队列重试仍强制抑制，绝不再发可选邮件，Q040）
 * - 已过期、已接收或载荷已清除的任务拒绝盲目重发
 */
export async function retryAdminMailJob(params: {
  actor: AuthActor;
  mailJobId: string;
  reason: string;
  requestId: string;
}): Promise<{
  id: string;
  status: "queued" | "failed" | "cancelled";
  kind: string;
  reason?: string;
}> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      event_key: string;
      template: MailTemplateId;
      recipient_hash: string;
      sealed_payload: string | null;
      status: MailJobStatus;
      attempts: number;
      expires_at: Date | null;
    }>(
      `SELECT "id"::text, "event_key", "template", "recipient_hash", "sealed_payload", "status", "attempts", "expires_at"
       FROM "mail_jobs"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.mailJobId],
    );
    const job = res.rows[0];
    if (!job) {
      throw new AppError("NOT_FOUND", { message: "邮件任务不存在" });
    }

    if (job.status === "accepted") {
      throw new AppError("VERSION_CONFLICT", { message: "该邮件已被 SMTP 接收，禁止重复发送" });
    }

    const now = new Date();
    if (job.expires_at && job.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", { message: "邮件任务已过期，不可重试" });
    }

    // 1. 抑制名单检查（硬退信 / 投诉）
    const suppRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "suppressions"
       WHERE "recipient_hash" = $1 AND ("until_at" IS NULL OR "until_at" > $2)
       LIMIT 1`,
      [job.recipient_hash, now],
    );
    if (suppRes.rowCount && suppRes.rowCount > 0) {
      await client.query(
        `UPDATE "mail_jobs" SET "status" = 'suppressed', "sealed_payload" = NULL, "updated_at" = $2 WHERE "id" = $1`,
        [job.id, now],
      );
      await client.query(
        `INSERT INTO "mail_logs" ("job_id", "attempt", "masked_recipient", "result", "error_class")
         VALUES ($1, $2, '***', 'suppressed', 'SUPPRESSED')`,
        [job.id, job.attempts + 1],
      );
      await writeAdminAudit(client, {
        actorId: params.actor.id,
        action: "mail.retry.suppressed",
        target: `mail_job:${job.id}`,
        reason: params.reason,
        maskedDiff: { template: job.template, errorClass: "SUPPRESSED" },
        requestId: params.requestId,
        result: "ok",
      });
      return { id: job.id, status: "cancelled", kind: "mail_retry", reason: "SUPPRESSED" };
    }

    if (!job.sealed_payload) {
      throw new AppError("VERSION_CONFLICT", {
        message: "邮件短期投递载荷已清除，无法重试",
      });
    }

    // 2. 解密载荷仅用于核对收件人最新偏好（Q040：退订后重试必须遵守偏好抑制）
    let payload: MailJobSealedPayload;
    try {
      const raw = decryptEnvelope(job.sealed_payload, `mail_job:${job.event_key}`);
      payload = JSON.parse(raw) as MailJobSealedPayload;
    } catch {
      await client.query(
        `UPDATE "mail_jobs" SET "status" = 'failed', "sealed_payload" = NULL, "updated_at" = $2 WHERE "id" = $1`,
        [job.id, now],
      );
      return { id: job.id, status: "failed", kind: "mail_retry", reason: "DECRYPT_FAILED" };
    }

    const maskedRecipient = maskRecipientEmail(payload.to);

    if (payload.userId) {
      const uRes = await client.query<{
        status: string;
        mail_prefs: Record<string, unknown> | null;
      }>(`SELECT "status", "mail_prefs" FROM "users" WHERE "id" = $1`, [payload.userId]);
      const u = uRes.rows[0];
      if (!u || u.status === "closing" || u.status === "erased") {
        await client.query(
          `UPDATE "mail_jobs" SET "status" = 'suppressed', "sealed_payload" = NULL, "updated_at" = $2 WHERE "id" = $1`,
          [job.id, now],
        );
        await client.query(
          `INSERT INTO "mail_logs" ("job_id", "attempt", "masked_recipient", "result", "error_class")
           VALUES ($1, $2, $3, 'suppressed', 'USER_INACTIVE')`,
          [job.id, job.attempts + 1, maskedRecipient],
        );
        return { id: job.id, status: "cancelled", kind: "mail_retry", reason: "USER_INACTIVE" };
      }

      if (!isTemplateAllowedByPrefs(job.template, u.mail_prefs)) {
        await client.query(
          `UPDATE "mail_jobs" SET "status" = 'suppressed', "sealed_payload" = NULL, "updated_at" = $2 WHERE "id" = $1`,
          [job.id, now],
        );
        await client.query(
          `INSERT INTO "mail_logs" ("job_id", "attempt", "masked_recipient", "result", "error_class")
           VALUES ($1, $2, $3, 'suppressed', 'PREF_OPTED_OUT')`,
          [job.id, job.attempts + 1, maskedRecipient],
        );
        await writeAdminAudit(client, {
          actorId: params.actor.id,
          action: "mail.retry.suppressed",
          target: `mail_job:${job.id}`,
          reason: params.reason,
          maskedDiff: { template: job.template, maskedRecipient, errorClass: "PREF_OPTED_OUT" },
          requestId: params.requestId,
          result: "ok",
        });
        return { id: job.id, status: "cancelled", kind: "mail_retry", reason: "PREF_OPTED_OUT" };
      }
    }

    // 3. 重新入队并写 outbox 事件
    await client.query(
      `UPDATE "mail_jobs"
       SET "status" = 'queued',
           "next_at" = $2,
           "lease_until" = NULL,
           "updated_at" = $2
       WHERE "id" = $1`,
      [job.id, now],
    );

    const retrySeq = job.attempts + 1;
    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at", "created_at", "updated_at")
       VALUES ($1, 'mail.requested', $2, $3, $4::jsonb, 'pending', $5, $5, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `mail.retry:${job.id}:${retrySeq}`,
        job.id,
        retrySeq,
        JSON.stringify({ mailJobId: job.id }),
        now,
      ],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "mail.retry.queued",
      target: `mail_job:${job.id}`,
      reason: params.reason,
      maskedDiff: {
        template: job.template,
        maskedRecipient,
        previousStatus: job.status,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: job.id, status: "queued", kind: "mail_retry" };
  });
}
