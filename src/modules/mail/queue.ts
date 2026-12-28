import type { Pool, PoolClient } from "pg";
import {
  decryptEnvelope,
  encryptEnvelope,
  hashToken,
  type KeyRing,
} from "@/lib/crypto";
import { logger } from "@/lib/logger";
import type { RegisteredConsumer } from "@/worker/jobs";
import type { MailTemplateId } from "./catalog";
import { renderMailTemplate, type MailVariables } from "./render";
import { classifySmtpError, type SmtpTransportAdapter } from "./smtp";
import { isTemplateAllowedByPrefs } from "./unsubscribe";

export type MailJobStatus =
  | "queued"
  | "sending"
  | "accepted"
  | "retry_wait"
  | "failed"
  | "unknown"
  | "suppressed";

/** docs/10-mail.md 固定指数退避阶梯（分钟）：1, 5, 30, 120 */
export const MAIL_RETRY_BACKOFF_MINUTES = [1, 5, 30, 120] as const;

export interface MailJobSealedPayload {
  /** 可选目标用户 ID；存在时发信前重查 users.mail_prefs 与账户状态 */
  userId?: string;
  to: string;
  template: MailTemplateId;
  variables?: MailVariables;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  preferencesUrl?: string;
  listUnsubscribeUrl?: string;
  fromNameOverride?: string;
  fromEmailOverride?: string;
  replyToOverride?: string;
}

export interface EnqueueMailJobInput {
  eventKey: string;
  template: MailTemplateId;
  payload: MailJobSealedPayload;
  expiresAt: Date;
  nextAt?: Date;
  keyRing?: KeyRing;
}

export interface EnqueueMailJobResult {
  id: string;
  messageId: string;
  deduplicated: boolean;
}

interface MailJobRow {
  id: string;
  event_key: string;
  template: string;
  recipient_hash: string;
  sealed_payload: string | null;
  message_id: string;
  status: MailJobStatus;
  attempts: number;
  next_at: Date | null;
  expires_at: Date | null;
}

function mailJobAad(eventKey: string): string {
  return `mail_job:${eventKey}`;
}

/**
 * 脱敏收件人邮箱供 mail_logs 记录（绝不落明文完整邮箱或令牌）。
 */
export function maskRecipientEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const visible = local.length <= 1 ? "*" : `${local[0]}***`;
  return `${visible}@${domain}`;
}

/**
 * 基于 eventKey 与 APP_URL 生成固定 Message-ID，便于跨重试与提供方对账追查。
 */
export function generateMailMessageId(eventKey: string, appUrl: string): string {
  let host = "openforum.local";
  try {
    host = new URL(appUrl).hostname || host;
  } catch {
    // 保持安全回退域名
  }
  const digest = hashToken(`msgid:${eventKey}`).slice(0, 32);
  return `<of-${digest}@${host}>`;
}

/**
 * 计算下一次退避重试时间（分钟阶梯 1, 5, 30, 120）。
 * 达到最大阶梯或超过任务 expiresAt 时返回 null（过期不再重试）。
 */
export function computeMailRetryAt(
  attemptsCompleted: number,
  now: Date,
  expiresAt?: Date | null,
): Date | null {
  const idx = attemptsCompleted - 1;
  if (idx < 0 || idx >= MAIL_RETRY_BACKOFF_MINUTES.length) {
    return null;
  }
  const minutes = MAIL_RETRY_BACKOFF_MINUTES[idx];
  if (minutes === undefined) return null;
  const nextAt = new Date(now.getTime() + minutes * 60_000);
  if (expiresAt && nextAt.getTime() >= expiresAt.getTime()) {
    return null;
  }
  return nextAt;
}

/**
 * 写入 mail_jobs（幂等键 event_key；短期载荷使用 AES-256-GCM 信封加密）。
 */
export async function enqueueMailJob(
  executor: Pick<Pool | PoolClient, "query">,
  input: EnqueueMailJobInput,
): Promise<EnqueueMailJobResult> {
  const recipientHash = hashToken(`recipient:${input.payload.to.trim().toLowerCase()}`);
  const messageId = generateMailMessageId(input.eventKey, input.payload.appUrl);
  const sealed = encryptEnvelope(
    JSON.stringify(input.payload),
    mailJobAad(input.eventKey),
    input.keyRing,
  );

  const nextAt = input.nextAt ?? new Date();
  const res = await executor.query<{ id: string; message_id: string }>(
    `INSERT INTO mail_jobs
       (event_key, template, recipient_hash, sealed_payload, message_id, status, attempts, next_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $7)
     ON CONFLICT (event_key) DO NOTHING
     RETURNING id::text, message_id`,
    [
      input.eventKey,
      input.template,
      recipientHash,
      sealed.envelope,
      messageId,
      nextAt,
      input.expiresAt,
    ],
  );

  const inserted = res.rows[0];
  if (inserted) {
    return {
      id: inserted.id,
      messageId: inserted.message_id,
      deduplicated: false,
    };
  }

  const existing = await executor.query<{ id: string; message_id: string }>(
    `SELECT id::text, message_id FROM mail_jobs WHERE event_key = $1 LIMIT 1`,
    [input.eventKey],
  );
  const row = existing.rows[0];
  return {
    id: row?.id ?? "0",
    messageId: row?.message_id ?? messageId,
    deduplicated: true,
  };
}

export interface ProcessMailJobDeps {
  adapter: SmtpTransportAdapter;
  keyRing?: KeyRing;
  now?: () => Date;
  repoRoot?: string;
}

export interface ProcessMailJobOutcome {
  jobId: string;
  status: MailJobStatus;
  errorClass?: string;
}

/**
 * 执行单条 mail_jobs 状态机流转：
 * queued/retry_wait -> sending -> accepted / retry_wait / failed / unknown / suppressed
 * 成功、永久失败、抑制或过期均立即清除 sealed_payload。
 */
export async function processMailJob(
  pool: Pool,
  jobId: string,
  deps: ProcessMailJobDeps,
): Promise<ProcessMailJobOutcome> {
  const now = deps.now ? deps.now() : new Date();

  // 1. 原子领取任务进入 sending 状态
  const claimed = await pool.query<MailJobRow>(
    `UPDATE mail_jobs
     SET status = 'sending',
         attempts = attempts + 1,
         lease_until = $2,
         updated_at = now()
     WHERE id = $1
       AND status IN ('queued', 'retry_wait')
     RETURNING id::text, event_key, template, recipient_hash, sealed_payload, message_id, status, attempts, next_at, expires_at`,
    [jobId, new Date(now.getTime() + 60_000)],
  );

  const job = claimed.rows[0];
  if (!job) {
    return { jobId, status: "suppressed", errorClass: "NOT_CLAIMABLE" };
  }

  const finalize = async (
    nextStatus: MailJobStatus,
    options: {
      maskedRecipient: string;
      errorClass?: string;
      clearPayload: boolean;
      nextAt?: Date | null;
      sentAt?: Date | null;
    },
  ): Promise<ProcessMailJobOutcome> => {
    await pool.query(
      `UPDATE mail_jobs
       SET status = $2,
           sealed_payload = CASE WHEN $3 THEN NULL ELSE sealed_payload END,
           next_at = $4,
           lease_until = NULL,
           updated_at = now()
       WHERE id = $1`,
      [job.id, nextStatus, options.clearPayload, options.nextAt ?? null],
    );

    await pool.query(
      `INSERT INTO mail_logs (job_id, attempt, masked_recipient, result, error_class, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        job.id,
        job.attempts,
        options.maskedRecipient,
        nextStatus,
        options.errorClass ?? null,
        options.sentAt ?? null,
      ],
    );

    return {
      jobId: job.id,
      status: nextStatus,
      errorClass: options.errorClass,
    };
  };

  // 2. 到期立即停止并销毁加密载荷
  if (job.expires_at && job.expires_at.getTime() <= now.getTime()) {
    return finalize("failed", {
      maskedRecipient: "***",
      errorClass: "EXPIRED",
      clearPayload: true,
    });
  }

  // 3. 校验抑制名单
  const suppRes = await pool.query<{ id: string }>(
    `SELECT id::text FROM suppressions
     WHERE recipient_hash = $1
       AND (until_at IS NULL OR until_at > $2)
     LIMIT 1`,
    [job.recipient_hash, now],
  );
  if (suppRes.rowCount && suppRes.rowCount > 0) {
    return finalize("suppressed", {
      maskedRecipient: "***",
      errorClass: "SUPPRESSED",
      clearPayload: true,
    });
  }

  if (!job.sealed_payload) {
    return finalize("failed", {
      maskedRecipient: "***",
      errorClass: "PAYLOAD_MISSING",
      clearPayload: true,
    });
  }

  // 4. 解密短期载荷并渲染模板（失败即销毁并记错）
  let payload: MailJobSealedPayload;
  try {
    const raw = decryptEnvelope(job.sealed_payload, mailJobAad(job.event_key), deps.keyRing);
    payload = JSON.parse(raw) as MailJobSealedPayload;
  } catch {
    return finalize("failed", {
      maskedRecipient: "***",
      errorClass: "DECRYPT_FAILED",
      clearPayload: true,
    });
  }

  const maskedRecipient = maskRecipientEmail(payload.to);

  // 4.5 发信前重读用户状态与可选邮件偏好（docs/10-mail.md：退订后队列重试不得再发可选邮件）
  if (payload.userId) {
    const userRes = await pool.query<{
      status: string;
      mail_prefs: Record<string, unknown> | null;
    }>(
      `SELECT status, mail_prefs FROM users WHERE id = $1 LIMIT 1`,
      [payload.userId],
    );
    const userRow = userRes.rows[0];
    if (!userRow || userRow.status === "closing" || userRow.status === "erased") {
      return finalize("suppressed", {
        maskedRecipient,
        errorClass: "USER_INACTIVE",
        clearPayload: true,
      });
    }
    if (!isTemplateAllowedByPrefs(payload.template, userRow.mail_prefs)) {
      return finalize("suppressed", {
        maskedRecipient,
        errorClass: "PREF_OPTED_OUT",
        clearPayload: true,
      });
    }
  }

  let rendered;
  try {
    rendered = renderMailTemplate({
      template: payload.template,
      variables: payload.variables,
      appUrl: payload.appUrl,
      siteName: payload.siteName,
      contactEmail: payload.contactEmail,
      timezone: payload.timezone,
      preferencesUrl: payload.preferencesUrl,
      repoRoot: deps.repoRoot,
    });
  } catch {
    return finalize("failed", {
      maskedRecipient,
      errorClass: "TEMPLATE_ERROR",
      clearPayload: true,
    });
  }

  // 5. 调 SMTP 发送并按返回/异常分类流转状态
  try {
    await deps.adapter.send({
      to: payload.to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      messageId: job.message_id,
      listUnsubscribeUrl: payload.listUnsubscribeUrl,
      fromNameOverride: payload.fromNameOverride,
      fromEmailOverride: payload.fromEmailOverride,
      replyToOverride: payload.replyToOverride,
    });

    return finalize("accepted", {
      maskedRecipient,
      clearPayload: true,
      sentAt: now,
    });
  } catch (err) {
    const classified = classifySmtpError(err);
    logger.warn("mail.send_failed", {
      jobId: job.id,
      template: job.template,
      attempt: job.attempts,
      errorClass: classified.errorClass,
      kind: classified.kind,
    });

    if (classified.kind === "unknown_after_data") {
      // DATA 阶段后断线：严禁盲目重发，保留载荷供人工/提供方核查或由运维处理
      return finalize("unknown", {
        maskedRecipient,
        errorClass: classified.errorClass,
        clearPayload: false,
      });
    }

    if (classified.kind === "permanent_5xx" || classified.kind === "config_blocked") {
      // 明确的永久 5xx 硬退信自动写入抑发名单，防止持续投递损害发信域信誉
      if (classified.kind === "permanent_5xx") {
        await pool
          .query(
            `INSERT INTO suppressions (recipient_hash, reason, until_at, created_at, updated_at)
             VALUES ($1, $2, NULL, $3, $3)
             ON CONFLICT (recipient_hash) DO NOTHING`,
            [job.recipient_hash, classified.errorClass, now],
          )
          .catch(() => undefined);
      }
      return finalize("failed", {
        maskedRecipient,
        errorClass: classified.errorClass,
        clearPayload: true,
      });
    }

    // 临时 4xx 错误：按 1/5/30/120 分钟指数退避重试，过期或超限转 failed
    const retryAt = computeMailRetryAt(job.attempts, now, job.expires_at);
    if (!retryAt) {
      return finalize("failed", {
        maskedRecipient,
        errorClass: `${classified.errorClass}_EXHAUSTED`,
        clearPayload: true,
      });
    }

    return finalize("retry_wait", {
      maskedRecipient,
      errorClass: classified.errorClass,
      clearPayload: false,
      nextAt: retryAt,
    });
  }
}

/**
 * 构造可注册至 OutboxConsumer (JobRegistry) 的 mail 消费者。
 */
export function createMailOutboxConsumer(
  pool: Pool,
  deps: ProcessMailJobDeps,
): RegisteredConsumer {
  return {
    name: "mail",
    eventKinds: ["mail.requested"],
    handler: async ({ event }) => {
      const mailJobId =
        typeof event.payload.mailJobId === "string" ? event.payload.mailJobId : null;
      if (!mailJobId) {
        logger.warn("mail.outbox_missing_job_id", { eventId: event.id });
        return;
      }
      await processMailJob(pool, mailJobId, deps);
    },
  };
}
