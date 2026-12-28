import fs from "node:fs/promises";
import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import type { IntegrationService, IntegrationStatus } from "@/contracts/settings";
import { getAppPool } from "@/db/client";
import { decryptEnvelope, encryptEnvelope } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { maskEmailForDisplay } from "@/modules/identity/pending";
import {
  NodemailerSmtpAdapter,
  parseBootstrapSmtpConfig,
  renderMailTemplate,
  validateSmtpTarget,
  type SmtpConfig,
  type SmtpTlsMode,
} from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService, getDefaultSection } from "@/modules/site";
import { withPgTransaction, writeAdminAudit } from "./guard";

const FEATURE_FLAG_SERVICES = new Set<IntegrationService>([
  "google",
  "github",
  "turnstile",
  "meilisearch",
]);

const SMTP_SECRET_KEY = "smtp:password";
const SMTP_SECRET_AAD = "integration:smtp:password";

function integrationConfigKey(service: IntegrationService): string {
  return `integration:${service}`;
}

interface StoredIntegrationMeta {
  enabled: boolean;
  lastCheckedAt: string | null;
  errorCode: string | null;
  host?: string;
  port?: number;
  tlsMode?: "implicit_tls" | "starttls";
  username?: string;
  fromName?: string;
  fromEmail?: string;
  replyTo?: string | null;
  timeoutMs?: number;
  ratePerMinute?: number;
}

function isServiceConfiguredByEnv(service: IntegrationService): boolean {
  switch (service) {
    case "google":
      return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
    case "github":
      return Boolean(process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim());
    case "turnstile":
      return Boolean(process.env.TURNSTILE_SITE_KEY?.trim() && process.env.TURNSTILE_SECRET_KEY?.trim());
    case "storage":
      return Boolean(process.env.S3_BUCKET?.trim() || process.env.STORAGE_ENDPOINT?.trim() || process.env.LOCAL_UPLOAD_DIR?.trim());
    case "meilisearch":
      return Boolean(process.env.MEILI_URL?.trim() || process.env.MEILISEARCH_URL?.trim());
    case "smtp":
      return Boolean(process.env.BOOTSTRAP_SMTP_URL?.trim());
  }
}

async function readIntegrationMeta(
  service: IntegrationService,
): Promise<{ meta: StoredIntegrationMeta; version: number }> {
  const pool = getAppPool();
  const res = await pool.query<{ value: unknown; version: string }>(
    `SELECT "value", "version"::text
     FROM "settings"
     WHERE "config_key" = $1 AND "state" = 'published'
     ORDER BY "revision" DESC, "id" DESC
     LIMIT 1`,
    [integrationConfigKey(service)],
  );
  const row = res.rows[0];
  if (!row || !row.value || typeof row.value !== "object") {
    return {
      meta: {
        enabled: false,
        lastCheckedAt: null,
        errorCode: null,
      },
      version: 0,
    };
  }
  const obj = row.value as Record<string, unknown>;
  return {
    meta: {
      enabled: Boolean(obj.enabled),
      lastCheckedAt: typeof obj.lastCheckedAt === "string" ? obj.lastCheckedAt : null,
      errorCode: typeof obj.errorCode === "string" ? obj.errorCode : null,
      ...(typeof obj.host === "string" ? { host: obj.host } : {}),
      ...(typeof obj.port === "number" ? { port: obj.port } : {}),
      ...(obj.tlsMode === "implicit_tls" || obj.tlsMode === "starttls" ? { tlsMode: obj.tlsMode } : {}),
      ...(typeof obj.username === "string" ? { username: obj.username } : {}),
      ...(typeof obj.fromName === "string" ? { fromName: obj.fromName } : {}),
      ...(typeof obj.fromEmail === "string" ? { fromEmail: obj.fromEmail } : {}),
      ...(obj.replyTo === null || typeof obj.replyTo === "string" ? { replyTo: obj.replyTo } : {}),
      ...(typeof obj.timeoutMs === "number" ? { timeoutMs: obj.timeoutMs } : {}),
      ...(typeof obj.ratePerMinute === "number" ? { ratePerMinute: obj.ratePerMinute } : {}),
    },
    version: Number(row.version),
  };
}

async function saveIntegrationMeta(
  client: Parameters<Parameters<typeof withPgTransaction>[0]>[0],
  service: IntegrationService,
  meta: StoredIntegrationMeta,
  actorId: string | null,
): Promise<number> {
  const key = integrationConfigKey(service);
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`openforum:${key}`]);
  const revRes = await client.query<{ max_rev: string | null }>(
    `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = $1`,
    [key],
  );
  const nextRev = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
  await client.query(
    `UPDATE "settings" SET "state" = 'archived', "updated_at" = now() WHERE "config_key" = $1 AND "state" = 'published'`,
    [key],
  );
  const ins = await client.query<{ version: string }>(
    `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision", "version")
     VALUES ($1, $2::jsonb, 'published', $3, $4, $4)
     RETURNING "version"::text`,
    [key, JSON.stringify(meta), actorId, nextRev],
  );
  return Number(ins.rows[0]?.version ?? nextRev);
}

/**
 * 读取脱敏集成状态（GET /api/admin/integrations/[service]）：
 * - 仅 owner + MFA + 近期二步
 * - 绝不返回 password / envelope / secret / username 凭据
 */
export async function getIntegrationStatus(params: {
  actor: AuthActor;
  service: IntegrationService;
}): Promise<IntegrationStatus> {
  await assertAuthorized(params.actor, "site:upgrade");
  const { meta } = await readIntegrationMeta(params.service);

  let configured = isServiceConfiguredByEnv(params.service);
  if (params.service === "smtp") {
    const secretRes = await getAppPool().query<{ id: string }>(
      `SELECT "id"::text FROM "secrets" WHERE "config_key" = $1`,
      [SMTP_SECRET_KEY],
    );
    configured = Boolean(meta.host && meta.fromEmail) || Boolean(secretRes.rows[0]) || configured;
  }

  return {
    service: params.service,
    enabled: meta.enabled,
    configured,
    lastCheckedAt: meta.lastCheckedAt,
    errorCode: meta.errorCode,
    ...(params.service === "smtp" && meta.host ? { host: meta.host } : {}),
    ...(params.service === "smtp" && meta.port ? { port: meta.port } : {}),
    ...(params.service === "smtp" && meta.tlsMode ? { tlsMode: meta.tlsMode } : {}),
    ...(params.service === "smtp" && meta.fromName ? { fromName: meta.fromName } : {}),
    ...(params.service === "smtp" && meta.fromEmail ? { fromEmail: meta.fromEmail } : {}),
  };
}

/**
 * 更新外部集成配置（PUT /api/admin/integrations/[service]）：
 * - 仅 owner + MFA + 近期二步
 * - SMTP password 字段只写不读：空字符串或省略表示保留原密文，clearPassword=true 表示显式清除
 * - 审计仅记脱敏差异，绝不记录密码或密文
 */
export async function updateIntegrationConfig(params: {
  actor: AuthActor;
  service: IntegrationService;
  fields: Record<string, unknown>;
  reason: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:upgrade");

  return withPgTransaction(async (client) => {
    const { meta: current } = await readIntegrationMeta(params.service);

    if (params.service !== "smtp") {
      const nextEnabled =
        typeof params.fields.enabled === "boolean" ? params.fields.enabled : current.enabled;
      const nextMeta: StoredIntegrationMeta = {
        ...current,
        enabled: nextEnabled,
      };
      const version = await saveIntegrationMeta(client, params.service, nextMeta, params.actor.id);

      // 同步 integration:<service>.enabled 至 settings.features 单一事实源
      if (FEATURE_FLAG_SERVICES.has(params.service)) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          "openforum:settings:features",
        ]);
        const featRes = await client.query<{ value: Record<string, unknown>; revision: string }>(
          `SELECT "value", "revision"::text FROM "settings"
           WHERE "config_key" = 'features' AND "state" = 'published'
           ORDER BY "revision" DESC, "id" DESC LIMIT 1`,
        );
        const maxRevRes = await client.query<{ max_rev: string | null }>(
          `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = 'features'`,
        );
        const nextFeatRev = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;
        const baseFeatures = {
          ...(getDefaultSection("features") as Record<string, unknown>),
          ...(featRes.rows[0]?.value ?? {}),
          [params.service]: nextEnabled,
        };
        await client.query(
          `UPDATE "settings" SET "state" = 'archived', "updated_at" = now()
           WHERE "config_key" = 'features' AND "state" = 'published'`,
        );
        const featIns = await client.query<{ id: string }>(
          `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision", "version")
           VALUES ('features', $1::jsonb, 'published', $2, $3, $3)
           RETURNING "id"::text`,
          [JSON.stringify(baseFeatures), params.actor.id, nextFeatRev],
        );
        await client.query(
          `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
           VALUES ($1, 'settings.published', $2, $3, $4::jsonb, 'pending', 0, now())
           ON CONFLICT ("event_key") DO NOTHING`,
          [
            `settings.published:features:${nextFeatRev}`,
            featIns.rows[0]!.id,
            nextFeatRev,
            JSON.stringify({ section: "features", revision: nextFeatRev, mode: "integration_sync", service: params.service }),
          ],
        );
      }

      await writeAdminAudit(client, {
        actorId: params.actor.id,
        action: `integration.update.${params.service}`,
        target: `integration:${params.service}`,
        reason: params.reason,
        maskedDiff: { beforeEnabled: current.enabled, afterEnabled: nextEnabled },
        requestId: params.requestId,
        result: "ok",
      });
      return { id: params.service, version, status: nextEnabled ? "enabled" : "disabled" };
    }

    // SMTP 专用处理（密码仅写、空字符串保留原密文、AES-256-GCM 独立 AAD）
    const nextMeta: StoredIntegrationMeta = {
      ...current,
      ...(typeof params.fields.enabled === "boolean" ? { enabled: params.fields.enabled } : {}),
      ...(typeof params.fields.host === "string" ? { host: params.fields.host.trim() } : {}),
      ...(typeof params.fields.port === "number" ? { port: params.fields.port } : {}),
      ...(params.fields.tlsMode === "implicit_tls" || params.fields.tlsMode === "starttls"
        ? { tlsMode: params.fields.tlsMode }
        : {}),
      ...(typeof params.fields.username === "string" ? { username: params.fields.username.trim() } : {}),
      ...(typeof params.fields.fromName === "string" ? { fromName: params.fields.fromName.trim() } : {}),
      ...(typeof params.fields.fromEmail === "string" ? { fromEmail: params.fields.fromEmail.trim() } : {}),
      ...(params.fields.replyTo === null || typeof params.fields.replyTo === "string"
        ? { replyTo: params.fields.replyTo }
        : {}),
      ...(typeof params.fields.timeoutMs === "number" ? { timeoutMs: params.fields.timeoutMs } : {}),
      ...(typeof params.fields.ratePerMinute === "number" ? { ratePerMinute: params.fields.ratePerMinute } : {}),
    };

    const passwordRaw = typeof params.fields.password === "string" ? params.fields.password : undefined;
    const clearPassword = params.fields.clearPassword === true;

    let passwordAction: "preserved" | "updated" | "cleared" = "preserved";
    if (clearPassword) {
      await client.query(`DELETE FROM "secrets" WHERE "config_key" = $1`, [SMTP_SECRET_KEY]);
      passwordAction = "cleared";
    } else if (passwordRaw !== undefined && passwordRaw.length > 0) {
      const sealed = encryptEnvelope(passwordRaw, SMTP_SECRET_AAD);
      await client.query(
        `INSERT INTO "secrets" ("config_key", "key_id", "envelope")
         VALUES ($1, $2, $3)
         ON CONFLICT ("config_key")
         DO UPDATE SET "key_id" = EXCLUDED."key_id", "envelope" = EXCLUDED."envelope", "version" = "secrets"."version" + 1, "updated_at" = now()`,
        [SMTP_SECRET_KEY, sealed.keyId, sealed.envelope],
      );
      passwordAction = "updated";
    }

    const version = await saveIntegrationMeta(client, "smtp", nextMeta, params.actor.id);

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "integration.update.smtp",
      target: "integration:smtp",
      reason: params.reason,
      maskedDiff: {
        enabled: nextMeta.enabled,
        host: nextMeta.host ?? null,
        port: nextMeta.port ?? null,
        tlsMode: nextMeta.tlsMode ?? null,
        fromEmail: nextMeta.fromEmail ? maskEmailForDisplay(nextMeta.fromEmail) : null,
        passwordAction,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: "smtp", version, status: nextMeta.enabled ? "enabled" : "disabled" };
  });
}

export async function resolveEffectiveSmtpConfig(): Promise<SmtpConfig> {
  const { meta } = await readIntegrationMeta("smtp");
  if (meta.host && meta.port && meta.fromEmail) {
    let password: string | undefined;
    const secretRes = await getAppPool().query<{ envelope: string }>(
      `SELECT "envelope" FROM "secrets" WHERE "config_key" = $1`,
      [SMTP_SECRET_KEY],
    );
    if (secretRes.rows[0]?.envelope) {
      password = decryptEnvelope(secretRes.rows[0].envelope, SMTP_SECRET_AAD);
    }
    const tlsMode: SmtpTlsMode = meta.tlsMode ?? "starttls";
    return {
      host: meta.host,
      port: meta.port,
      tlsMode,
      username: meta.username,
      password,
      fromName: meta.fromName ?? "OpenForum",
      fromEmail: meta.fromEmail,
      replyTo: meta.replyTo ?? undefined,
      timeoutMs: meta.timeoutMs ?? 10_000,
    };
  }
  return parseBootstrapSmtpConfig();
}

/**
 * 集成连通性测试 / 受限测邮（POST /api/admin/integrations/[service]/test）：
 * - 仅 owner + MFA + 近期二步
 * - SMTP 测邮强制仅发送至已验证操作者本人邮箱，客户端不可指定收件人
 */
export async function testIntegrationConnection(params: {
  actor: AuthActor;
  service: IntegrationService;
  appUrl: string;
  requestId: string;
  smtpAdapterFactory?: (config: SmtpConfig) => NodemailerSmtpAdapter;
}): Promise<{
  id: string;
  status: "succeeded" | "failed" | "configured_not_live_tested";
  kind: string;
  reason?: string;
}> {
  await assertAuthorized(params.actor, "site:upgrade");
  const now = new Date();
  const pool = getAppPool();

  if (params.service === "smtp") {
    // 严格读取操作者本人已验证邮箱
    const userRes = await pool.query<{ email: string; verified_at: Date | null }>(
      `SELECT "email", "verified_at" FROM "users" WHERE "id" = $1`,
      [params.actor.id],
    );
    const opUser = userRes.rows[0];
    if (!opUser || !opUser.verified_at || !opUser.email) {
      throw new AppError("FORBIDDEN", {
        message: "当前操作者邮箱尚未验证，无法发送测邮",
      });
    }

    const siteCfg = await new SiteSettingsService(new PgSiteRepository(pool)).getEffectiveSection("site");
    let smtpCfg: SmtpConfig;
    try {
      smtpCfg = await resolveEffectiveSmtpConfig();
      await validateSmtpTarget(smtpCfg);
    } catch (err) {
      const errorCode = err instanceof AppError ? err.code : "SMTP_CONFIG_ERROR";
      await withPgTransaction(async (client) => {
        const { meta } = await readIntegrationMeta("smtp");
        await saveIntegrationMeta(
          client,
          "smtp",
          { ...meta, lastCheckedAt: now.toISOString(), errorCode },
          params.actor.id,
        );
        await writeAdminAudit(client, {
          actorId: params.actor.id,
          action: "integration.test.smtp",
          target: "integration:smtp",
          maskedDiff: {
            recipient: maskEmailForDisplay(opUser.email),
            errorCode,
          },
          requestId: params.requestId,
          result: "error",
        });
      });
      throw err;
    }

    const rendered = renderMailTemplate({
      template: "smtp_test",
      variables: { time: now.toISOString() },
      appUrl: params.appUrl,
      siteName: siteCfg.values.name,
      contactEmail: siteCfg.values.contactEmail || smtpCfg.fromEmail,
      timezone: siteCfg.values.timezone,
    });

    const adapter = params.smtpAdapterFactory
      ? params.smtpAdapterFactory(smtpCfg)
      : new NodemailerSmtpAdapter(smtpCfg);
    try {
      await adapter.send({
        to: opUser.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId: `<of-smtp-test-${params.requestId}@openforum.local>`,
      });
      await withPgTransaction(async (client) => {
        const { meta } = await readIntegrationMeta("smtp");
        await saveIntegrationMeta(
          client,
          "smtp",
          { ...meta, lastCheckedAt: now.toISOString(), errorCode: null },
          params.actor.id,
        );
        await writeAdminAudit(client, {
          actorId: params.actor.id,
          action: "integration.test.smtp",
          target: "integration:smtp",
          maskedDiff: { recipient: maskEmailForDisplay(opUser.email), result: "accepted" },
          requestId: params.requestId,
          result: "ok",
        });
      });
      return { id: "1", status: "succeeded", kind: "integration_test_smtp" };
    } catch (err) {
      const errorCode = err instanceof AppError ? err.code : "SMTP_SEND_FAILED";
      await withPgTransaction(async (client) => {
        const { meta } = await readIntegrationMeta("smtp");
        await saveIntegrationMeta(
          client,
          "smtp",
          { ...meta, lastCheckedAt: now.toISOString(), errorCode },
          params.actor.id,
        );
        await writeAdminAudit(client, {
          actorId: params.actor.id,
          action: "integration.test.smtp",
          target: "integration:smtp",
          maskedDiff: { recipient: maskEmailForDisplay(opUser.email), errorCode },
          requestId: params.requestId,
          result: "error",
        });
      });
      return { id: "1", status: "failed", kind: "integration_test_smtp", reason: errorCode };
    } finally {
      adapter.close();
    }
  }

  // 非 SMTP 集成：真实轻量连通探测（无在线轻量探针的服务如实返回 configured_not_live_tested）
  let probeStatus: "succeeded" | "failed" | "configured_not_live_tested" = "failed";
  let errorCode: string | null = "NOT_CONFIGURED";

  if (params.service === "meilisearch") {
    const meiliUrl = (process.env.MEILISEARCH_URL ?? process.env.MEILI_URL ?? "").trim().replace(/\/+$/, "");
    if (!meiliUrl) {
      probeStatus = "failed";
      errorCode = "NOT_CONFIGURED";
    } else {
      try {
        const res = await fetch(`${meiliUrl}/health`, {
          method: "GET",
          signal: AbortSignal.timeout(3000),
        });
        const body = (await res.json().catch(() => null)) as { status?: unknown } | null;
        if (res.ok && body?.status === "available") {
          probeStatus = "succeeded";
          errorCode = null;
        } else {
          probeStatus = "failed";
          errorCode = `MEILI_HTTP_${res.status}`;
        }
      } catch {
        probeStatus = "failed";
        errorCode = "MEILI_UNAVAILABLE";
      }
    }
  } else if (params.service === "storage") {
    const driver = (process.env.STORAGE_DRIVER ?? "local").trim().toLowerCase();
    if (driver === "s3") {
      const region = process.env.S3_REGION?.trim() ?? "";
      const bucket = process.env.S3_BUCKET?.trim() ?? "";
      const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() ?? "";
      const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim() ?? "";
      const endpoint = process.env.S3_ENDPOINT?.trim() || process.env.STORAGE_ENDPOINT?.trim() || undefined;
      if (!region || !bucket || !accessKeyId || !secretAccessKey) {
        probeStatus = "failed";
        errorCode = "NOT_CONFIGURED";
      } else {
        const client = new S3Client({
          region,
          ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
          credentials: { accessKeyId, secretAccessKey },
        });
        try {
          await client.send(
            new HeadBucketCommand({ Bucket: bucket }),
            { abortSignal: AbortSignal.timeout(5000) },
          );
          probeStatus = "succeeded";
          errorCode = null;
        } catch {
          probeStatus = "failed";
          errorCode = "STORAGE_UNAVAILABLE";
        } finally {
          client.destroy();
        }
      }
    } else {
      const dir = (process.env.UPLOAD_DIR ?? process.env.LOCAL_UPLOAD_DIR ?? "").trim();
      if (!dir) {
        probeStatus = "configured_not_live_tested";
        errorCode = null;
      } else {
        try {
          await fs.access(dir);
          probeStatus = "succeeded";
          errorCode = null;
        } catch {
          probeStatus = "failed";
          errorCode = "STORAGE_DIR_UNAVAILABLE";
        }
      }
    }
  } else {
    const configured = isServiceConfiguredByEnv(params.service);
    if (configured) {
      probeStatus = "configured_not_live_tested";
      errorCode = null;
    } else {
      probeStatus = "failed";
      errorCode = "NOT_CONFIGURED";
    }
  }

  await withPgTransaction(async (client) => {
    const { meta } = await readIntegrationMeta(params.service);
    await saveIntegrationMeta(
      client,
      params.service,
      { ...meta, lastCheckedAt: now.toISOString(), errorCode },
      params.actor.id,
    );
    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: `integration.test.${params.service}`,
      target: `integration:${params.service}`,
      maskedDiff: { probeStatus, errorCode },
      requestId: params.requestId,
      result: probeStatus === "failed" ? "error" : "ok",
    });
  });

  return {
    id: "1",
    status: probeStatus,
    kind: `integration_test_${params.service}`,
    ...(errorCode ? { reason: errorCode } : {}),
  };
}
