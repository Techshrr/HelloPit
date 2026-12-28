import type { Pool } from "pg";
import { decryptEnvelope } from "../../lib/crypto";
import { logger } from "../../lib/logger";
import {
  processMailJob,
  type ProcessMailJobOutcome,
} from "../../modules/mail/queue";
import {
  NodemailerSmtpAdapter,
  parseBootstrapSmtpConfig,
  type SmtpConfig,
  type SmtpTlsMode,
  type SmtpTransportAdapter,
} from "../../modules/mail/smtp";
import { getEventKindsForConsumer } from "./event-map";
import { insertNotificationIdempotent } from "./notifications";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

const SMTP_SECRET_KEY = "smtp:password";
const SMTP_SECRET_AAD = "integration:smtp:password";
const DEFAULT_SMTP_CACHE_TTL_MS = 30_000;

export interface ResolvedSmtpSource {
  source: "db" | "bootstrap_env";
  fingerprint: string;
  config: SmtpConfig;
}

/**
 * 从环境变量构造引导期 SMTP 适配器（BOOTSTRAP_SMTP_URL）。
 * 未配置时返回 null 并记录告警（禁止静默假装发送成功）。
 */
export function resolveSmtpAdapterFromEnv(): SmtpTransportAdapter | null {
  const rawUrl = process.env.BOOTSTRAP_SMTP_URL?.trim();
  if (!rawUrl) {
    logger.warn("mail.smtp_unconfigured", {
      reason: "BOOTSTRAP_SMTP_URL_MISSING",
    });
    return null;
  }

  try {
    const rawFrom = process.env.BOOTSTRAP_FROM?.trim() ?? "";
    const angleMatch = rawFrom.match(/^(.*?)<([^>]+)>$/);
    const fromName =
      angleMatch?.[1]?.trim().replace(/^["']|["']$/g, "") ||
      process.env.SITE_NAME ||
      "OpenForum";
    const fromEmail = angleMatch?.[2]?.trim() || rawFrom || undefined;

    const config = parseBootstrapSmtpConfig({
      smtpUrl: rawUrl,
      fromEmail,
      fromName,
      appEnv: process.env.APP_ENV,
    });
    return new NodemailerSmtpAdapter(config, {
      appEnv: process.env.APP_ENV,
      allowedHostsRaw: process.env.SMTP_ALLOWED_HOSTS,
    });
  } catch (err) {
    logger.error("mail.smtp_config_invalid", { error: err });
    return null;
  }
}

/**
 * 从数据库优先读取 /admin/smtp 加密配置（settings + secrets），
 * 若无有效 DB 配置（未填写或未启用）则回退 BOOTSTRAP_SMTP_URL / BOOTSTRAP_FROM。
 */
export async function resolveEffectiveSmtpConfigFromDb(
  pool: Pool,
): Promise<ResolvedSmtpSource | null> {
  const settingsRes = await pool.query<{
    value: unknown;
    revision: string | number;
    version: string | number;
  }>(
    `SELECT "value", "revision"::text, "version"::text
     FROM "settings"
     WHERE "config_key" = 'integration:smtp'
       AND "state" = 'published'
     ORDER BY "revision" DESC, "id" DESC
     LIMIT 1`,
  );

  const row = settingsRes.rows[0];
  if (row && row.value && typeof row.value === "object" && !Array.isArray(row.value)) {
    const meta = row.value as Record<string, unknown>;
    const enabled = meta.enabled !== false;
    const host = typeof meta.host === "string" ? meta.host.trim() : "";
    const port = typeof meta.port === "number" ? meta.port : Number(meta.port);
    const fromEmail = typeof meta.fromEmail === "string" ? meta.fromEmail.trim() : "";

    if (enabled && host && Number.isInteger(port) && port > 0 && port <= 65535 && fromEmail) {
      const secretRes = await pool.query<{
        envelope: string;
        version: string | number;
      }>(
        `SELECT "envelope", "version"::text
         FROM "secrets"
         WHERE "config_key" = $1
         LIMIT 1`,
        [SMTP_SECRET_KEY],
      );
      const secretRow = secretRes.rows[0];
      let password: string | undefined;
      if (secretRow?.envelope) {
        try {
          password = decryptEnvelope(secretRow.envelope, SMTP_SECRET_AAD);
        } catch (err) {
          logger.error("mail.smtp_secret_decrypt_failed", { error: err });
          throw err;
        }
      }

      const appEnv = (process.env.APP_ENV ?? "development").trim();
      let tlsMode: SmtpTlsMode;
      if (
        meta.tlsMode === "implicit_tls" ||
        meta.tlsMode === "starttls" ||
        meta.tlsMode === "plain"
      ) {
        tlsMode = meta.tlsMode;
      } else if (appEnv !== "production" && (port === 1025 || port === 1027)) {
        tlsMode = "plain";
      } else if (port === 465) {
        tlsMode = "implicit_tls";
      } else {
        tlsMode = "starttls";
      }

      const fromName =
        typeof meta.fromName === "string" && meta.fromName.trim()
          ? meta.fromName.trim()
          : process.env.SITE_NAME?.trim() || "OpenForum";
      const username =
        typeof meta.username === "string" && meta.username.trim()
          ? meta.username.trim()
          : undefined;
      const replyTo =
        typeof meta.replyTo === "string" && meta.replyTo.trim()
          ? meta.replyTo.trim()
          : undefined;
      const timeoutMs =
        typeof meta.timeoutMs === "number" && Number.isFinite(meta.timeoutMs) && meta.timeoutMs >= 1000
          ? meta.timeoutMs
          : 10_000;

      const config: SmtpConfig = {
        host,
        port,
        tlsMode,
        username,
        password,
        fromName,
        fromEmail,
        replyTo,
        timeoutMs,
      };
      const fingerprint = `db:rev=${row.revision}:ver=${row.version}:sec=${secretRow?.version ?? "none"}:${host}:${port}:${tlsMode}:${fromEmail}`;
      return { source: "db", fingerprint, config };
    }
  }

  // 回退环境变量 BOOTSTRAP_SMTP_URL / BOOTSTRAP_FROM
  const rawUrl = process.env.BOOTSTRAP_SMTP_URL?.trim();
  if (!rawUrl) {
    return null;
  }

  const rawFrom = process.env.BOOTSTRAP_FROM?.trim() ?? "";
  const angleMatch = rawFrom.match(/^(.*?)<([^>]+)>$/);
  const fromName =
    angleMatch?.[1]?.trim().replace(/^["']|["']$/g, "") ||
    process.env.SITE_NAME ||
    "OpenForum";
  const fromEmail = angleMatch?.[2]?.trim() || rawFrom || undefined;

  const config = parseBootstrapSmtpConfig({
    smtpUrl: rawUrl,
    fromEmail,
    fromName,
    appEnv: process.env.APP_ENV,
  });
  const fingerprint = `env:${config.host}:${config.port}:${config.tlsMode}:${config.fromEmail}:${config.username ?? ""}`;
  return { source: "bootstrap_env", fingerprint, config };
}

export interface DynamicSmtpResolver {
  resolve: () => Promise<SmtpTransportAdapter | null>;
  invalidate: () => void;
  close: () => void;
}

const activeResolvers = new Set<DynamicSmtpResolver>();

/**
 * 失效进程内全部动态 SMTP 配置缓存（在收到 settings.published 时调用）。
 */
export function resetSmtpAdapterCache(): void {
  for (const resolver of activeResolvers) {
    resolver.invalidate();
  }
}

/**
 * 构造带短 TTL 缓存与指纹比对的动态 SMTP 解析器：
 * - 优先读取 DB `/admin/smtp` 加密配置，无有效配置再回退 BOOTSTRAP_SMTP_URL；
 * - 配置未变更时复用现有 Nodemailer 连接池，变更或失效时安全关闭旧连接并重建。
 */
export function createDynamicSmtpResolver(
  pool: Pool,
  options: {
    ttlMs?: number;
    now?: () => number;
    adapterFactory?: (config: SmtpConfig) => SmtpTransportAdapter;
  } = {},
): DynamicSmtpResolver {
  const ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_SMTP_CACHE_TTL_MS);
  const nowFn = options.now ?? (() => Date.now());
  const adapterFactory =
    options.adapterFactory ??
    ((config: SmtpConfig) =>
      new NodemailerSmtpAdapter(config, {
        appEnv: process.env.APP_ENV,
        allowedHostsRaw: process.env.SMTP_ALLOWED_HOSTS,
      }));

  let cachedAdapter: SmtpTransportAdapter | null = null;
  let cachedFingerprint: string | null = null;
  let cachedSource: "db" | "bootstrap_env" | "none" | null = null;
  let expiresAtMs = 0;
  let loggedUnconfigured = false;

  const disposeCached = () => {
    if (cachedAdapter && typeof cachedAdapter.close === "function") {
      try {
        cachedAdapter.close();
      } catch {
        // 忽略关闭旧连接异常
      }
    }
    cachedAdapter = null;
    cachedFingerprint = null;
    cachedSource = null;
  };

  const resolver: DynamicSmtpResolver = {
    resolve: async () => {
      const now = nowFn();
      if (cachedSource !== null && now < expiresAtMs) {
        return cachedAdapter;
      }

      let resolved: ResolvedSmtpSource | null;
      try {
        resolved = await resolveEffectiveSmtpConfigFromDb(pool);
      } catch (err) {
        logger.error("mail.smtp_resolve_failed", { error: err });
        // 刷新失败时立即失效并抛错（不静默沿用可能已吊销的旧凭据）
        disposeCached();
        expiresAtMs = 0;
        throw err;
      }

      if (!resolved) {
        disposeCached();
        cachedSource = "none";
        expiresAtMs = now + ttlMs;
        if (!loggedUnconfigured) {
          loggedUnconfigured = true;
          logger.warn("mail.smtp_unconfigured", {
            reason: "NO_DB_SMTP_AND_BOOTSTRAP_SMTP_URL_MISSING",
          });
        }
        return null;
      }

      loggedUnconfigured = false;
      if (cachedAdapter && cachedFingerprint === resolved.fingerprint) {
        expiresAtMs = now + ttlMs;
        return cachedAdapter;
      }

      const previousSource = cachedSource;
      disposeCached();
      cachedAdapter = adapterFactory(resolved.config);
      cachedFingerprint = resolved.fingerprint;
      cachedSource = resolved.source;
      expiresAtMs = now + ttlMs;

      if (previousSource !== null) {
        logger.info("mail.smtp_adapter_reloaded", {
          previousSource,
          source: resolved.source,
          host: resolved.config.host,
          port: resolved.config.port,
          tlsMode: resolved.config.tlsMode,
        });
      }
      return cachedAdapter;
    },
    invalidate: () => {
      expiresAtMs = 0;
      cachedFingerprint = null;
      cachedSource = null;
      // 关闭旧连接确保下一次投递必用最新凭据
      disposeCached();
    },
    close: () => {
      activeResolvers.delete(resolver);
      expiresAtMs = 0;
      disposeCached();
    },
  };

  activeResolvers.add(resolver);
  return resolver;
}

export interface MailPollResult {
  recoveredStale: number;
  claimed: number;
  accepted: number;
  retried: number;
  suppressed: number;
  failed: number;
  unknown: number;
}

/**
 * 独立 mail_jobs 表轮询消费器：
 * 1. 先回收 lease_until 已过期的 sending 任务回到 retry_wait，避免 Worker 崩溃后卡死；
 * 2. 查询 status IN ('queued', 'retry_wait') AND (next_at IS NULL OR next_at <= now()) 的到期任务；
 * 3. 逐条调用 processMailJob（原子领取、抑制名单与用户偏好重查、SMTP 真实投递、阶梯退避）。
 *
 * 若 adapter 传入 undefined 且提供 options.resolveAdapter，则每次轮询前动态热解析 DB/环境 SMTP 配置。
 */
export async function pollDueMailJobs(
  pool: Pool,
  adapter: SmtpTransportAdapter | null | undefined,
  options: {
    batchSize?: number;
    repoRoot?: string;
    now?: () => Date;
    resolveAdapter?: () => Promise<SmtpTransportAdapter | null>;
  } = {},
): Promise<MailPollResult> {
  const result: MailPollResult = {
    recoveredStale: 0,
    claimed: 0,
    accepted: 0,
    retried: 0,
    suppressed: 0,
    failed: 0,
    unknown: 0,
  };

  const effectiveAdapter =
    adapter !== undefined
      ? adapter
      : options.resolveAdapter
        ? await options.resolveAdapter()
        : null;

  if (!effectiveAdapter) {
    return result;
  }

  const now = options.now ? options.now() : new Date();
  const batchSize = Math.max(1, Math.min(100, options.batchSize ?? 25));

  // 1. 回收崩溃 Worker 遗留的租约过期 sending 任务
  const recovered = await pool.query(
    `UPDATE "mail_jobs"
     SET "status" = 'retry_wait',
         "lease_until" = NULL,
         "next_at" = COALESCE("next_at", $1),
         "updated_at" = $1
     WHERE "status" = 'sending'
       AND "lease_until" IS NOT NULL
       AND "lease_until" < $1`,
    [now],
  );
  result.recoveredStale = recovered.rowCount ?? 0;

  // 2. 查询当前可领取的到期邮件任务（processMailJob 内部还会再做原子状态领取）
  const dueRes = await pool.query<{ id: string }>(
    `SELECT "id"::text
     FROM "mail_jobs"
     WHERE "status" IN ('queued', 'retry_wait')
       AND ("next_at" IS NULL OR "next_at" <= $1)
     ORDER BY COALESCE("next_at", "created_at") ASC, "id" ASC
     LIMIT $2`,
    [now, batchSize],
  );

  for (const row of dueRes.rows) {
    const outcome: ProcessMailJobOutcome = await processMailJob(pool, row.id, {
      adapter: effectiveAdapter,
      repoRoot: options.repoRoot,
      now: options.now,
    });
    if (outcome.errorClass === "NOT_CLAIMABLE") {
      // 已被其他并发路径（如 outbox mail.requested / 其他 Worker）领取
      continue;
    }
    result.claimed += 1;
    switch (outcome.status) {
      case "accepted":
        result.accepted += 1;
        break;
      case "retry_wait":
        result.retried += 1;
        break;
      case "suppressed":
        result.suppressed += 1;
        break;
      case "failed":
        result.failed += 1;
        break;
      case "unknown":
        result.unknown += 1;
        break;
      default:
        break;
    }
  }

  return result;
}

async function resolveMailJobId(
  pool: Pool,
  payload: Record<string, unknown>,
  eventKey: string,
): Promise<{ id: string; status: string } | null> {
  const rawJobId = payload.mailJobId;
  if (typeof rawJobId === "string" && /^[1-9][0-9]*$/.test(rawJobId)) {
    const byId = await pool.query<{ id: string; status: string }>(
      `SELECT "id"::text, "status" FROM "mail_jobs" WHERE "id" = $1 LIMIT 1`,
      [rawJobId],
    );
    return byId.rows[0] ?? null;
  }

  const byKey = await pool.query<{ id: string; status: string }>(
    `SELECT "id"::text, "status" FROM "mail_jobs" WHERE "event_key" = $1 LIMIT 1`,
    [eventKey],
  );
  return byKey.rows[0] ?? null;
}

async function resolveConsumerAdapter(
  deps: WorkerRuntimeDeps,
): Promise<SmtpTransportAdapter | null> {
  if (deps.resolveSmtpAdapter) {
    return deps.resolveSmtpAdapter();
  }
  return deps.smtpAdapter ?? null;
}

/**
 * 构造真实 mail outbox 消费者：
 * - 拒绝缺失 mailJobId 的 mail.requested 伪成功，抛错进入 retry/dead；
 * - 驱动 mail.welcome / mail.welcome_seed 立即投递（优先动态读取 DB /admin/smtp 加密配置）；
 * - 收到 settings.published 时立即失效 SMTP 缓存并回调 onSettingsChanged。
 */
export function createMailConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("mail");
  return {
    name: "mail",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();

      if (event.kind === "settings.published") {
        resetSmtpAdapterCache();
        await deps.onSettingsChanged?.(event.payload);
        logger.info("worker.settings_refreshed", {
          eventId: event.id,
          section: typeof event.payload.section === "string" ? event.payload.section : undefined,
          revision: event.revision,
        });
        return;
      }

      if (event.kind === "mail.requested") {
        const mailJobId =
          typeof event.payload.mailJobId === "string" ? event.payload.mailJobId : null;
        if (!mailJobId || !/^[1-9][0-9]*$/.test(mailJobId)) {
          throw new Error(`mail.requested 事件缺少合法 mailJobId (eventId=${event.id})`);
        }
        const adapter = await resolveConsumerAdapter(deps);
        if (!adapter) {
          throw new Error(`SMTP 适配器未配置，无法投递 mail_job=${mailJobId}`);
        }
        const outcome = await processMailJob(deps.pool, mailJobId, {
          adapter,
          repoRoot: deps.repoRoot,
          now: deps.now,
        });
        logger.info("mail.outbox_processed", {
          eventId: event.id,
          mailJobId,
          status: outcome.status,
          errorClass: outcome.errorClass,
        });
        return;
      }

      if (event.kind === "mail.welcome" || event.kind === "mail.welcome_seed") {
        const job = await resolveMailJobId(deps.pool, event.payload, event.eventKey);
        if (!job) {
          throw new Error(`未找到 ${event.kind} 对应的 mail_jobs 记录 (eventKey=${event.eventKey})`);
        }
        if (job.status === "queued" || job.status === "retry_wait") {
          const adapter = await resolveConsumerAdapter(deps);
          if (!adapter) {
            throw new Error(`SMTP 适配器未配置，无法投递 mail_job=${job.id}`);
          }
          await processMailJob(deps.pool, job.id, {
            adapter,
            repoRoot: deps.repoRoot,
            now: deps.now,
          });
        }
        return;
      }

      // user.created / identity.changed / password.changed
      const maybeJob = await resolveMailJobId(deps.pool, event.payload, event.eventKey);
      if (maybeJob) {
        if (maybeJob.status === "queued" || maybeJob.status === "retry_wait") {
          const adapter = await resolveConsumerAdapter(deps);
          if (!adapter) {
            throw new Error(`SMTP 适配器未配置，无法投递 mail_job=${maybeJob.id}`);
          }
          await processMailJob(deps.pool, maybeJob.id, {
            adapter,
            repoRoot: deps.repoRoot,
            now: deps.now,
          });
        }
        return;
      }

      const userId =
        typeof event.payload.userId === "string"
          ? event.payload.userId
          : event.aggregateId;
      const titleMap: Record<string, string> = {
        "user.created": "欢迎加入社区",
        "identity.changed": "账号绑定信息已变更",
        "password.changed": "登录密码已变更",
      };
      await insertNotificationIdempotent(deps.pool, {
        recipientId: userId,
        eventKey: event.eventKey,
        kind: "security",
        target: {
          title: titleMap[event.kind] ?? "账号安全提醒",
          excerpt:
            event.kind === "user.created"
              ? "您的账号已创建成功，祝您在社区交流愉快。"
              : "如非本人操作，请立即检查安全设置并修改密码。",
          link: event.kind === "user.created" ? "/" : "/settings/security",
          eventKind: event.kind,
        },
        now,
      });
    },
  };
}
