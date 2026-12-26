import { getAppPool } from "@/db/client";
import { generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import type { AuthProvider, UserRole } from "@/contracts/auth";
import { confirmMfaEnrollment, prepareMfaEnrollment } from "./mfa";
import {
  decryptChallengeJson,
  recordSecurityAuditAndNotify,
} from "./oauth-common";
import { isPrivilegedRole } from "./session";

const MFA_ENROLL_CHALLENGE_TTL_MS = 10 * 60 * 1000;

export interface LinkedIdentitySummary {
  provider: AuthProvider;
  linkedAt: string;
}

export interface UserSecuritySummary {
  hasPassword: boolean;
  mfaEnabled: boolean;
  mfaMandatory: boolean;
  identities: LinkedIdentitySummary[];
}

/**
 * 读取当前用户的绑定身份与安全状态摘要（不返回任何 subject 或密文）。
 */
export async function getUserSecuritySummary(userId: string): Promise<UserSecuritySummary> {
  const pool = getAppPool();
  const userRes = await pool.query<{
    password_hash: string | null;
    role: UserRole;
    mfa_enabled: boolean;
  }>(
    `SELECT
       u."password_hash",
       u."role",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "users" u
     WHERE u."id" = $1`,
    [userId],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }

  const idRes = await pool.query<{
    provider: AuthProvider;
    linked_at: Date;
  }>(
    `SELECT "provider", "linked_at"
     FROM "identities"
     WHERE "user_id" = $1
     ORDER BY "linked_at" ASC`,
    [userId],
  );

  return {
    hasPassword: Boolean(user.password_hash),
    mfaEnabled: Boolean(user.mfa_enabled),
    mfaMandatory: isPrivilegedRole(user.role),
    identities: idRes.rows.map((r) => ({
      provider: r.provider,
      linkedAt: r.linked_at.toISOString(),
    })),
  };
}

/**
 * 确认第三方账号绑定（POST /api/auth/link）：
 * 必须已登录、处于 5 分钟近期认证内，消费 oauth_link_confirm 挑战并锁用户行校验唯一性。
 */
export async function confirmIdentityLink(params: {
  userId: string;
  challengeId: string;
  recentlyElevated: boolean;
  browserHash?: string | null;
  requestId: string;
  now?: Date;
}): Promise<{ ok: true; provider: AuthProvider; alreadyLinked: boolean }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "绑定第三方账号需要 5 分钟内完成近期认证",
    });
  }

  const now = params.now ?? new Date();
  const digest = hashToken(params.challengeId);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    // 锁定用户行，与解绑/其他绑定操作串行化
    const userRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [params.userId],
    );
    if (!userRes.rows[0]) {
      throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
    }

    // 原子消费绑定确认挑战
    const chRes = await client.query<{
      id: string;
      browser_hash: string | null;
      sealed_payload: string | null;
    }>(
      `UPDATE "auth_challenges"
       SET "consumed_at" = $3, "updated_at" = $3
       WHERE "digest" = $1
         AND "kind" = 'oauth_link_confirm'
         AND "user_id" = $2
         AND "consumed_at" IS NULL
         AND "expires_at" > $3
       RETURNING "id"::text, "browser_hash", "sealed_payload"`,
      [digest, params.userId, now],
    );
    const ch = chRes.rows[0];
    if (!ch || !ch.sealed_payload) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "绑定确认挑战无效或已过期，请重新发起绑定",
      });
    }
    if (params.browserHash && ch.browser_hash && ch.browser_hash !== params.browserHash) {
      throw new AppError("FORBIDDEN", {
        message: "绑定确认必须在发起绑定的同一浏览器中完成",
      });
    }

    const payload = decryptChallengeJson<{
      provider: AuthProvider;
      subject: string;
    }>(ch.sealed_payload, `auth_challenge:link:${params.userId}`);

    // 检查 (provider, subject) 是否已绑定
    const existingRes = await client.query<{ user_id: string }>(
      `SELECT "user_id"::text
       FROM "identities"
       WHERE "provider" = $1 AND "subject" = $2
       FOR UPDATE`,
      [payload.provider, payload.subject],
    );
    if (existingRes.rows[0]) {
      if (existingRes.rows[0].user_id !== params.userId) {
        throw new AppError("IDENTITY_CONFLICT", {
          message: "该第三方身份已绑定其他账号，不可转移",
        });
      }
      await client.query("COMMIT");
      return { ok: true, provider: payload.provider, alreadyLinked: true };
    }

    // 检查该用户是否已绑定同 provider 的其他身份
    const sameProviderRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "identities"
       WHERE "user_id" = $1 AND "provider" = $2`,
      [params.userId, payload.provider],
    );
    if (sameProviderRes.rows[0]) {
      throw new AppError("IDENTITY_CONFLICT", {
        message: `当前账号已绑定一个 ${payload.provider} 身份，请先解绑后再更换`,
      });
    }

    await client.query(
      `INSERT INTO "identities" ("user_id", "provider", "subject", "linked_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $4, $4)`,
      [params.userId, payload.provider, payload.subject, now],
    );

    await recordSecurityAuditAndNotify({
      userId: params.userId,
      action: "identity.link",
      target: `user:${params.userId}`,
      maskedDiff: { provider: payload.provider },
      requestId: params.requestId,
      summary: `已绑定 ${payload.provider === "google" ? "Google" : "GitHub"} 第三方登录方式`,
      client,
    });

    await client.query("COMMIT");
    return { ok: true, provider: payload.provider, alreadyLinked: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 解绑第三方身份（DELETE /api/auth/identities/{provider}）：
 * 事务内锁用户行 `FOR UPDATE` 串行化，绝不允许移除最后一种有效登录凭据。
 */
export async function unlinkIdentity(params: {
  userId: string;
  provider: AuthProvider;
  recentlyElevated: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ ok: true }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "解绑第三方账号需要 5 分钟内完成近期认证",
    });
  }

  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    // 关键并发防护：锁 users 行，保证并发解绑两个仅剩的身份时严格串行
    const userRes = await client.query<{
      id: string;
      password_hash: string | null;
    }>(
      `SELECT "id"::text, "password_hash"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
    }

    const identitiesRes = await client.query<{
      id: string;
      provider: AuthProvider;
    }>(
      `SELECT "id"::text, "provider"
       FROM "identities"
       WHERE "user_id" = $1
       FOR UPDATE`,
      [params.userId],
    );

    const target = identitiesRes.rows.find((row) => row.provider === params.provider);
    if (!target) {
      throw new AppError("NOT_FOUND", {
        message: `当前账号未绑定 ${params.provider}`,
      });
    }

    const hasPassword = Boolean(user.password_hash);
    const remainingIdentities = identitiesRes.rows.length - 1;
    if (!hasPassword && remainingIdentities < 1) {
      throw new AppError("IDENTITY_CONFLICT", {
        message: "不能解绑最后一种有效登录凭据，请先设置本地密码或绑定其他身份",
      });
    }

    await client.query(`DELETE FROM "identities" WHERE "id" = $1`, [target.id]);

    await recordSecurityAuditAndNotify({
      userId: params.userId,
      action: "identity.unlink",
      target: `user:${params.userId}`,
      maskedDiff: { provider: params.provider },
      requestId: params.requestId,
      summary: `已解绑 ${params.provider === "google" ? "Google" : "GitHub"} 第三方登录方式`,
      client,
    });

    await client.query("COMMIT");
    return { ok: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 为已登录且近期认证的用户准备 TOTP 配对信息（POST /api/auth/mfa/enroll）。
 */
export async function startMfaEnrollmentForUser(params: {
  userId: string;
  recentlyElevated: boolean;
  browserHash?: string | null;
  now?: Date;
}): Promise<{
  challengeId: string;
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
}> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "启用二步验证需要 5 分钟内完成近期认证",
    });
  }

  const pool = getAppPool();
  const now = params.now ?? new Date();
  const userRes = await pool.query<{ email: string; username: string }>(
    `SELECT "email", "username" FROM "users" WHERE "id" = $1`,
    [params.userId],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }

  const bundle = await prepareMfaEnrollment({
    userId: params.userId,
    accountLabel: user.email || user.username,
  });

  const challengeId = generateToken(24);
  const expiresAt = new Date(now.getTime() + MFA_ENROLL_CHALLENGE_TTL_MS);
  await pool.query(
    `INSERT INTO "auth_challenges"
       ("digest", "kind", "user_id", "browser_hash", "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, 'mfa_enroll', $2, $3, $4, NULL, $5, $5)`,
    [hashToken(challengeId), params.userId, params.browserHash ?? null, expiresAt, now],
  );

  return {
    challengeId,
    secret: bundle.secret,
    otpauthUrl: bundle.otpauthUrl,
    qrCodeDataUrl: bundle.qrCodeDataUrl,
  };
}

/**
 * 确认首次 TOTP 配对并一次性交付 10 枚单次恢复码（POST /api/auth/mfa/confirm）。
 */
export async function finishMfaEnrollmentForUser(params: {
  userId: string;
  challengeId: string;
  totp: string;
  recentlyElevated: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ recoveryCodes: string[] }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "确认二步验证需要 5 分钟内完成近期认证",
    });
  }

  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const chRes = await client.query<{ id: string }>(
      `UPDATE "auth_challenges"
       SET "consumed_at" = $3, "updated_at" = $3
       WHERE "digest" = $1
         AND "kind" = 'mfa_enroll'
         AND "user_id" = $2
         AND "consumed_at" IS NULL
         AND "expires_at" > $3
       RETURNING "id"::text`,
      [hashToken(params.challengeId), params.userId, now],
    );
    if (!chRes.rows[0]) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "二步验证配对挑战无效或已过期，请重新发起配对",
      });
    }

    const result = await confirmMfaEnrollment({
      userId: params.userId,
      token: params.totp,
      now,
      client,
    });

    await recordSecurityAuditAndNotify({
      userId: params.userId,
      action: "mfa.enable",
      target: `user:${params.userId}`,
      requestId: params.requestId,
      summary: "已启用 TOTP 二步验证并生成 10 枚单次恢复码",
      client,
    });

    await client.query("COMMIT");
    return { recoveryCodes: result.recoveryCodes };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 关闭非强制二步验证（DELETE /api/auth/mfa）：
 * 管理角色（moderator / admin / owner）严格禁止关闭二步验证。
 */
export async function disableMfaForUser(params: {
  userId: string;
  recentlyElevated: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ ok: true }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "关闭二步验证需要 5 分钟内完成近期认证",
    });
  }

  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    // 实时锁用户行并校验最新角色，防止角色提升后旧会话绕过禁关限制
    const userRes = await client.query<{ role: UserRole }>(
      `SELECT "role" FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [params.userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
    }
    if (isPrivilegedRole(user.role)) {
      throw new AppError("FORBIDDEN", {
        message: "管理角色（版主、管理员、所有者）必须保留二步验证，不可关闭",
      });
    }

    const delFactor = await client.query(
      `DELETE FROM "mfa_factors" WHERE "user_id" = $1`,
      [params.userId],
    );
    if ((delFactor.rowCount ?? 0) === 0) {
      throw new AppError("NOT_FOUND", { message: "当前未启用二步验证" });
    }

    await client.query(`DELETE FROM "recovery_codes" WHERE "user_id" = $1`, [
      params.userId,
    ]);

    await recordSecurityAuditAndNotify({
      userId: params.userId,
      action: "mfa.disable",
      target: `user:${params.userId}`,
      requestId: params.requestId,
      summary: "已关闭 TOTP 二步验证",
      client,
    });

    await client.query("COMMIT");
    return { ok: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
