import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import type { ServiceChoices } from "@/contracts/account";

export const COOKIE_PURPOSES = ["identityPrompt", "telemetry", "analytics"] as const;
export type CookiePurpose = (typeof COOKIE_PURPOSES)[number];

export interface PreferencesRecord {
  choices: ServiceChoices;
  revision: number;
  policyVersion: string;
  changedAt: string | null;
}

export function subjectHashForPreference(input: {
  userId?: string | null;
  browserHash?: string | null;
}): string {
  if (input.userId) {
    return hashToken(`pref_user:${input.userId}`);
  }
  if (input.browserHash) {
    return hashToken(`pref_browser:${input.browserHash}`);
  }
  throw new AppError("VALIDATION_ERROR", {
    message: "缺少偏好主体标识",
  });
}

async function getLatestCookiesPolicyVersion(): Promise<string> {
  const db = getAppPool();
  const res = await db.query<{ revision: string }>(
    `SELECT COALESCE(MAX("revision"), 1)::text AS revision
     FROM "legal_documents"
     WHERE "slug" = 'cookies' AND "status" = 'published'`,
  );
  return `r${res.rows[0]?.revision ?? "1"}`;
}

/**
 * 读取当前主体的隐私与可选服务偏好（默认全部拒绝 false）。
 */
export async function getPreferencesForSubject(subjectHash: string): Promise<PreferencesRecord> {
  const db = getAppPool();
  const res = await db.query<{
    purpose: string;
    allowed: boolean;
    policy_version: string;
    changed_at: Date;
    version: string;
  }>(
    `SELECT "purpose", "allowed", "policy_version", "changed_at", "version"::text
     FROM "preferences"
     WHERE "subject_hash" = $1`,
    [subjectHash],
  );

  const choices: ServiceChoices = {
    identityPrompt: false,
    telemetry: false,
    analytics: false,
  };
  let maxRev = 0;
  let latestPolicy = "r1";
  let latestChangedAt: Date | null = null;

  for (const row of res.rows) {
    if (row.purpose === "identityPrompt" || row.purpose === "telemetry" || row.purpose === "analytics") {
      choices[row.purpose] = Boolean(row.allowed);
    }
    const v = Number(row.version);
    if (v > maxRev) maxRev = v;
    if (!latestChangedAt || row.changed_at.getTime() > latestChangedAt.getTime()) {
      latestChangedAt = row.changed_at;
      latestPolicy = row.policy_version;
    }
  }

  return {
    choices,
    revision: maxRev,
    policyVersion: latestPolicy,
    changedAt: latestChangedAt ? latestChangedAt.toISOString() : null,
  };
}

/**
 * 更新可选服务偏好（默认拒绝、允许随时撤回、乐观锁 revision 检查）。
 */
export async function updatePreferencesForSubject(params: {
  subjectHash: string;
  choices: ServiceChoices;
  revision: number;
  now?: Date;
}): Promise<PreferencesRecord> {
  const now = params.now ?? new Date();
  const policyVersion = await getLatestCookiesPolicyVersion();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const curRes = await client.query<{ max_ver: string }>(
      `SELECT COALESCE(MAX("version"), 0)::text AS max_ver
       FROM "preferences"
       WHERE "subject_hash" = $1`,
      [params.subjectHash],
    );
    const currentRev = Number(curRes.rows[0]?.max_ver ?? "0");
    if (params.revision > 0 && currentRev > 0 && params.revision !== currentRev) {
      throw new AppError("VERSION_CONFLICT", {
        message: "偏好设置已在其他窗口更新，请刷新后重试",
        details: { currentRevision: currentRev, submittedRevision: params.revision },
      });
    }

    const nextRev = Math.max(currentRev, params.revision) + 1;

    for (const purpose of COOKIE_PURPOSES) {
      const allowed = Boolean(params.choices[purpose]);
      await client.query(
        `INSERT INTO "preferences"
           ("subject_hash", "purpose", "allowed", "policy_version", "changed_at", "version")
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ("subject_hash", "purpose")
         DO UPDATE SET
           "allowed" = EXCLUDED."allowed",
           "policy_version" = EXCLUDED."policy_version",
           "changed_at" = EXCLUDED."changed_at",
           "version" = EXCLUDED."version",
           "updated_at" = now()`,
        [params.subjectHash, purpose, allowed, policyVersion, now, String(nextRev)],
      );
    }

    await client.query("COMMIT");
    return {
      choices: {
        identityPrompt: Boolean(params.choices.identityPrompt),
        telemetry: Boolean(params.choices.telemetry),
        analytics: Boolean(params.choices.analytics),
      },
      revision: nextRev,
      policyVersion,
      changedAt: now.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
