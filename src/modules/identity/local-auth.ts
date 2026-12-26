import type { Pool } from "pg";
import { getAppPool } from "@/db/client";
import { hashPassword, hashToken, verifyPassword, verifyPasswordDummy } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { enqueueMailJob } from "@/modules/mail";
import { hashInviteCode } from "@/modules/invites/service";
import {
  MFA_CHALLENGE_TTL_MS,
  PENDING_TTL_MS,
  VERIFY_EMAIL_TTL_MS,
  consumeAuthChallengeByToken,
  createAuthChallenge,
  createPendingSignup,
  findAuthChallengeByToken,
  invalidateOpenChallengesByEmailHash,
  maskEmailForDisplay,
  normalizeEmailAddress,
} from "./pending";
import {
  consumeRecoveryCode,
  verifyAndConsumeTotp,
} from "./mfa";
import {
  createSession,
  isPrivilegedRole,
  rotateSession,
  type AuthenticatedSession,
  type CreateSessionResult,
} from "./session";
import type { UserRole, UserStatus } from "@/contracts/auth";

export const GENERIC_REGISTER_MESSAGE = "若该地址可用，我们会发送验证邮件，请查收收件箱。";
export const GENERIC_LOGIN_ERROR = "邮箱或密码不正确";

/**
 * 申请邮箱注册（docs/03-auth.md）：
 * - 统一 202 防枚举，未建用户、未占用户名、不扣码
 * - 命中现有账号仅向原邮箱发送 existing_login 提示
 * - 重发仅保留最新有效挑战
 */
export async function requestEmailRegistration(params: {
  email: string;
  inviteCode?: string | null;
  browserHash?: string | null;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ accepted: true; message: string }> {
  const normalized = normalizeEmailAddress(params.email);
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existing = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "email_key" = $1`,
      [normalized.key],
    );

    if (existing.rows[0]) {
      // 命中旧账号仅发送登录提示，返回相同 202 文案
      const eventKey = `existing_login:${existing.rows[0].id}:${Math.floor(now.getTime() / (15 * 60 * 1000))}`;
      await enqueueMailJob(client, {
        eventKey,
        template: "existing_login",
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        payload: {
          userId: existing.rows[0].id,
          to: normalized.original,
          template: "existing_login",
          siteName: params.siteName,
          contactEmail: params.contactEmail,
          appUrl: params.appUrl,
          timezone: params.timezone ?? "Asia/Shanghai",
        },
      });
      await client.query("COMMIT");
      return { accepted: true, message: GENERIC_REGISTER_MESSAGE };
    }

    // 尝试解析可选邀请码 ID（绝不扣码，仅保存提示）
    let inviteId: string | null = null;
    const trimmedInvite = params.inviteCode?.trim();
    if (trimmedInvite) {
      const invRes = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "invites"
         WHERE "code_hash" = $1 AND "status" = 'active' AND "expires_at" > $2`,
        [hashInviteCode(trimmedInvite), now],
      );
      inviteId = invRes.rows[0]?.id ?? null;
    }

    // 重发仅保留最新有效挑战
    await invalidateOpenChallengesByEmailHash({
      kind: "verify_email",
      emailHash: normalized.emailHash,
      now,
      client,
    });

    const challenge = await createAuthChallenge({
      kind: "verify_email",
      browserHash: params.browserHash ?? null,
      stateHash: normalized.emailHash,
      payload: {
        email: normalized.original,
        emailKey: normalized.key,
        inviteId,
      },
      ttlMs: VERIFY_EMAIL_TTL_MS,
      now,
      client,
    });

    await enqueueMailJob(client, {
      eventKey: `verify_email:${challenge.id}`,
      template: "verify_email",
      expiresAt: challenge.expiresAt,
      payload: {
        to: normalized.original,
        template: "verify_email",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: {
          token: challenge.rawToken,
        },
      },
    });

    await client.query("COMMIT");
    return { accepted: true, message: GENERIC_REGISTER_MESSAGE };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 只读预览邮箱验证令牌（GET /api/auth/verify-email 绝不消费令牌）。
 */
export async function previewEmailVerificationToken(
  rawToken: string,
  options: { now?: Date; pool?: Pool } = {},
): Promise<{
  valid: boolean;
  kind?: "verify_email" | "waitlist_verify" | "pending_email";
  maskedEmail?: string;
  expiresAt?: string;
}> {
  const pool = options.pool ?? getAppPool();
  const now = options.now ?? new Date();
  const found = await findAuthChallengeByToken<{ email?: string; emailKey?: string }>(
    rawToken,
    undefined,
    { client: pool },
  );
  if (
    !found ||
    found.consumedAt !== null ||
    found.expiresAt.getTime() <= now.getTime() ||
    (found.kind !== "verify_email" &&
      found.kind !== "waitlist_verify" &&
      found.kind !== "pending_email")
  ) {
    return { valid: false };
  }
  const email = found.payload?.email ?? found.payload?.emailKey ?? "";
  return {
    valid: true,
    kind: found.kind,
    maskedEmail: email ? maskEmailForDisplay(email) : "***",
    expiresAt: found.expiresAt.toISOString(),
  };
}

export type ConfirmVerifyEmailResult =
  | {
      next: "complete_signup";
      pendingToken: string;
      pendingExpiresAt: Date;
      maskedEmail: string;
    }
  | {
      next: "waitlist";
      maskedEmail: string;
    };

/**
 * 显式 POST 确认邮箱验证令牌（单次消费）：
 * - verify_email：签发 15m HttpOnly pending Cookie，进入 /complete-signup
 * - pending_email：更新已有 pending_signups 的已验证邮箱，重新签发 15m pending Cookie
 * - waitlist_verify：标记 waitlist 已验证，严禁把候补证明当作注册资格
 */
export async function confirmEmailVerificationToken(params: {
  rawToken: string;
  browserHash: string;
  now?: Date;
  pool?: Pool;
}): Promise<ConfirmVerifyEmailResult> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const challenge = await consumeAuthChallengeByToken<{
      email?: string;
      emailKey?: string;
      inviteId?: string | null;
      pendingId?: string;
    }>(params.rawToken, ["verify_email", "waitlist_verify", "pending_email"], {
      now,
      client,
    });

    const emailKey = challenge.payload?.emailKey;
    const emailOriginal = challenge.payload?.email ?? emailKey;
    if (!emailKey || !emailOriginal) {
      throw new AppError("TOKEN_EXPIRED", { message: "验证令牌载荷无效，请重新发起" });
    }

    if (challenge.kind === "waitlist_verify") {
      await client.query(
        `UPDATE "waitlist"
         SET "status" = 'pending',
             "verified_at" = $2,
             "updated_at" = $2
         WHERE "email_key" = $1
           AND "status" = 'unverified'`,
        [emailKey, now],
      );
      await client.query("COMMIT");
      return {
        next: "waitlist",
        maskedEmail: maskEmailForDisplay(emailOriginal),
      };
    }

    if (challenge.kind === "pending_email" && challenge.payload?.pendingId) {
      // 严禁补邮撞上已有账号时静默合并
      const existingOwner = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "users" WHERE "email_key" = $1`,
        [emailKey],
      );
      if (existingOwner.rows[0]) {
        throw new AppError("IDENTITY_CONFLICT", {
          message: "该邮箱已关联其他账号，请先使用原账号登录后再到安全设置绑定第三方身份",
        });
      }

      // 锁定并消费原 pending 行，完整继承 provider/subject/invite_id/bypass_evidence
      const origRes = await client.query<{
        id: string;
        provider: "google" | "github" | null;
        subject: string | null;
        invite_id: string | null;
        bypass_evidence: Record<string, unknown> | null;
      }>(
        `UPDATE "pending_signups"
         SET "consumed_at" = $2,
             "updated_at" = $2
         WHERE "id" = $1
           AND "consumed_at" IS NULL
           AND "expires_at" > $2
         RETURNING "id"::text, "provider", "subject", "invite_id"::text, "bypass_evidence"`,
        [challenge.payload.pendingId, now],
      );
      const orig = origRes.rows[0];
      if (!orig) {
        throw new AppError("TOKEN_EXPIRED", {
          message: "待注册会话已失效或已被使用，请重新发起授权",
        });
      }

      const mergedEvidence: Record<string, unknown> = {
        ...(orig.bypass_evidence ?? {}),
        emailOriginal,
      };
      const pendingCreated = await createPendingSignup({
        emailKey,
        verifiedAt: now,
        provider: orig.provider,
        subject: orig.subject,
        inviteId: orig.invite_id,
        browserHash: params.browserHash,
        bypassEvidence: mergedEvidence,
        ttlMs: PENDING_TTL_MS,
        now,
        client,
      });
      await client.query("COMMIT");
      return {
        next: "complete_signup",
        pendingToken: pendingCreated.rawToken,
        pendingExpiresAt: pendingCreated.pending.expiresAt,
        maskedEmail: maskEmailForDisplay(emailOriginal),
      };
    }

    // 标准邮箱注册 verify_email -> 签发 15 分钟 pending
    const created = await createPendingSignup({
      emailKey,
      verifiedAt: now,
      browserHash: params.browserHash,
      inviteId: challenge.payload?.inviteId ?? null,
      bypassEvidence: { emailOriginal },
      ttlMs: PENDING_TTL_MS,
      now,
      client,
    });

    await client.query("COMMIT");
    return {
      next: "complete_signup",
      pendingToken: created.rawToken,
      pendingExpiresAt: created.pending.expiresAt,
      maskedEmail: maskEmailForDisplay(emailOriginal),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export type LoginResult =
  | {
      next: "done";
      session: CreateSessionResult;
      user: {
        id: string;
        username: string;
        displayName: string;
        role: UserRole;
      };
    }
  | {
      next: "mfa";
      challengeToken: string;
      expiresAt: Date;
    };

/**
 * 本地邮箱 + 密码登录（docs/03-auth.md）：
 * - 用户不存在或无本地密码时走等价假校验 verifyPasswordDummy
 * - 失败统一报错「邮箱或密码不正确」
 * - 成功后才检查封禁/注销状态
 * - 开启 MFA 或管理角色先签 5m 受限挑战，不直接发正式会话
 */
export async function loginWithPassword(params: {
  email: string;
  password: string;
  agentLabel?: string | null;
  browserHash?: string | null;
  now?: Date;
  pool?: Pool;
}): Promise<LoginResult> {
  const normalized = normalizeEmailAddress(params.email);
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();

  const res = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    password_hash: string | null;
    role: UserRole;
    status: UserStatus;
    auth_epoch: number;
    mfa_enabled: boolean;
  }>(
    `SELECT
       u."id"::text,
       u."username",
       u."display_name",
       u."password_hash",
       u."role",
       u."status",
       u."auth_epoch",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "users" u
     WHERE u."email_key" = $1`,
    [normalized.key],
  );
  const user = res.rows[0];
  if (!user || !user.password_hash) {
    await verifyPasswordDummy(params.password);
    throw new AppError("UNAUTHORIZED", { message: GENERIC_LOGIN_ERROR });
  }

  const verified = await verifyPassword(params.password, user.password_hash);
  if (!verified.valid) {
    throw new AppError("UNAUTHORIZED", { message: GENERIC_LOGIN_ERROR });
  }

  // 旧参数格式仅在验证正确后自动重算升级
  if (verified.needsRehash) {
    const newHash = await hashPassword(params.password, undefined, {
      skipPolicyCheck: true,
    });
    await pool.query(
      `UPDATE "users" SET "password_hash" = $2, "updated_at" = $3 WHERE "id" = $1`,
      [user.id, newHash, now],
    );
  }

  // 验证成功后才披露账号状态限制
  if (user.status === "banned" || user.status === "closing" || user.status === "erased") {
    throw new AppError("ACCOUNT_RESTRICTED", {
      message: "当前账号已被限制或正在注销中，无法登录",
    });
  }

  // 已开 TOTP 或管理角色：先签发 5 分钟受限挑战，未经二步无业务会话
  if (user.mfa_enabled || isPrivilegedRole(user.role)) {
    const challenge = await createAuthChallenge({
      kind: "mfa_login",
      userId: user.id,
      browserHash: params.browserHash ?? null,
      epoch: user.auth_epoch,
      payload: {
        agentLabel: params.agentLabel ?? null,
        mfaEnabled: Boolean(user.mfa_enabled),
      },
      ttlMs: MFA_CHALLENGE_TTL_MS,
      now,
      client: pool,
    });
    return {
      next: "mfa",
      challengeToken: challenge.rawToken,
      expiresAt: challenge.expiresAt,
    };
  }

  const session = await createSession({
    userId: user.id,
    agentLabel: params.agentLabel,
    elevated: false,
    now,
    client: pool,
  });

  return {
    next: "done",
    session,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role,
    },
  };
}

/**
 * 完成登录二步挑战（POST /api/auth/challenge）：
 * 校验 5m mfa_login 挑战 -> 校验 TOTP 或单次恢复码 -> 原子消费挑战 -> 签发正式会话。
 */
export async function completeLoginMfaChallenge(params: {
  challengeToken: string;
  totp?: string;
  recoveryCode?: string;
  agentLabel?: string | null;
  now?: Date;
  pool?: Pool;
}): Promise<{
  session: CreateSessionResult;
  usedRecoveryCode: boolean;
}> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();

  const challenge = await findAuthChallengeByToken<{ agentLabel?: string | null }>(
    params.challengeToken,
    "mfa_login",
    { client: pool },
  );
  if (
    !challenge ||
    !challenge.userId ||
    challenge.consumedAt !== null ||
    challenge.expiresAt.getTime() <= now.getTime()
  ) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "二步验证挑战已失效，请重新登录",
    });
  }

  // 确认用户 auth_epoch 未发生变化
  const userRes = await pool.query<{ auth_epoch: number; status: UserStatus; mfa_enabled: boolean }>(
    `SELECT
       u."auth_epoch",
       u."status",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "users" u
     WHERE u."id" = $1`,
    [challenge.userId],
  );
  const user = userRes.rows[0];
  if (!user || user.status === "banned" || user.status === "closing" || user.status === "erased") {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "账号状态不允许登录" });
  }
  if (challenge.epoch !== null && user.auth_epoch !== challenge.epoch) {
    throw new AppError("TOKEN_EXPIRED", { message: "账号安全状态已变更，请重新登录" });
  }
  if (!user.mfa_enabled) {
    throw new AppError("MFA_REQUIRED", {
      message: "管理账号尚未绑定二步验证，请先完成安全配置",
    });
  }

  let usedRecoveryCode = false;
  if (params.totp) {
    await verifyAndConsumeTotp({
      userId: challenge.userId,
      token: params.totp,
      challengeId: challenge.id,
      now,
      client: pool,
    });
  } else if (params.recoveryCode) {
    await consumeRecoveryCode({
      userId: challenge.userId,
      code: params.recoveryCode,
      now,
    });
    usedRecoveryCode = true;
  } else {
    throw new AppError("VALIDATION_ERROR", {
      message: "请输入 6 位动态验证码或恢复码",
    });
  }

  // 原子消费挑战防止并发重放
  await consumeAuthChallengeByToken(params.challengeToken, "mfa_login", {
    now,
    client: pool,
  });

  const session = await createSession({
    userId: challenge.userId,
    agentLabel: params.agentLabel ?? challenge.payload?.agentLabel ?? null,
    elevated: false,
    now,
    client: pool,
  });

  return { session, usedRecoveryCode };
}

/**
 * 近期再认证（POST /api/auth/reauth）：
 * 验证原密码（及已启用 TOTP），同事务轮转当前会话并写入 elevated_at=now()（5 分钟窗口）。
 */
export async function performRecentReauth(params: {
  session: AuthenticatedSession;
  password?: string;
  totp?: string;
  proof?: string;
  browserHash?: string | null;
  agentLabel?: string | null;
  now?: Date;
  pool?: Pool;
}): Promise<CreateSessionResult> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();

  const userRes = await pool.query<{
    password_hash: string | null;
    auth_epoch: number;
    mfa_enabled: boolean;
  }>(
    `SELECT
       u."password_hash",
       u."auth_epoch",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "users" u
     WHERE u."id" = $1`,
    [params.session.user.id],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "账号不存在" });
  }

  let verifiedAny = false;
  if (params.proof) {
    const consumed = await consumeAuthChallengeByToken(params.proof, "reauth_proof", {
      now,
      client: pool,
    });
    if (consumed.userId !== params.session.user.id) {
      throw new AppError("FORBIDDEN", { message: "再认证凭证与当前用户不匹配" });
    }
    if (
      consumed.browserHash &&
      params.browserHash &&
      consumed.browserHash !== params.browserHash
    ) {
      throw new AppError("CSRF_INVALID", { message: "再认证凭证与当前浏览器不匹配" });
    }
    if (consumed.epoch !== null && consumed.epoch !== user.auth_epoch) {
      throw new AppError("TOKEN_EXPIRED", { message: "账号安全状态已变更，请重新验证" });
    }
    verifiedAny = true;
  } else if (params.password) {
    if (!user.password_hash) {
      await verifyPasswordDummy(params.password);
      throw new AppError("UNAUTHORIZED", { message: "当前账号未设置本地密码" });
    }
    const check = await verifyPassword(params.password, user.password_hash);
    if (!check.valid) {
      throw new AppError("UNAUTHORIZED", { message: "当前密码不正确" });
    }
    verifiedAny = true;
  }

  if (user.mfa_enabled) {
    if (!params.totp) {
      throw new AppError("MFA_REQUIRED", {
        message: "已启用二步验证，请输入 6 位动态验证码",
      });
    }
    await verifyAndConsumeTotp({
      userId: params.session.user.id,
      token: params.totp,
      challengeId: `reauth:${params.session.session.id}`,
      now,
      client: pool,
    });
    verifiedAny = true;
  } else if (params.totp) {
    throw new AppError("VALIDATION_ERROR", { message: "尚未启用二步验证" });
  }

  if (!verifiedAny) {
    throw new AppError("VALIDATION_ERROR", { message: "请提供有效的认证凭据" });
  }

  return rotateSession({
    sessionId: params.session.session.id,
    userId: params.session.user.id,
    agentLabel: params.agentLabel,
    elevate: true,
    now,
  });
}

export function buildHashKeyForRateLimit(prefix: string, raw: string): string {
  return `${prefix}:${hashToken(raw.trim().toLowerCase())}`;
}
