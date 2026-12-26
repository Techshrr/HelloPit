import type { Pool } from "pg";
import { getAppPool } from "@/db/client";
import { hashPassword } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { enqueueMailJob } from "@/modules/mail";
import {
  CHANGE_EMAIL_TTL_MS,
  RESET_PASSWORD_TTL_MS,
  SETUP_PASSWORD_TTL_MS,
  consumeAuthChallengeByToken,
  createAuthChallenge,
  invalidateOpenChallengesForUser,
  normalizeEmailAddress,
} from "./pending";
import { revokeAllSessions, type AuthenticatedSession } from "./session";

export const GENERIC_FORGOT_MESSAGE = "若该地址可用，我们会发送下一步说明。";

function formatEventTime(now: Date, timezone = "Asia/Shanghai"): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

/**
 * 申请忘记密码（docs/03-auth.md）：
 * - 始终返回相同 202
 * - 本地账号发送 30m 单次 reset_password 令牌
 * - 纯第三方账号仅发送 provider_hint（严禁通过忘记密码静默增设密码）
 */
export async function requestPasswordReset(params: {
  email: string;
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

    const res = await client.query<{
      id: string;
      email: string;
      email_key: string;
      password_hash: string | null;
      auth_epoch: number;
      status: string;
    }>(
      `SELECT "id"::text, "email", "email_key", "password_hash", "auth_epoch", "status"
       FROM "users"
       WHERE "email_key" = $1`,
      [normalized.key],
    );
    const user = res.rows[0];
    if (!user || user.status === "erased" || user.status === "closing") {
      await client.query("COMMIT");
      return { accepted: true, message: GENERIC_FORGOT_MESSAGE };
    }

    if (!user.password_hash) {
      // 纯第三方账号：仅发 provider_hint
      await enqueueMailJob(client, {
        eventKey: `provider_hint:${user.id}:${Math.floor(now.getTime() / (15 * 60 * 1000))}`,
        template: "provider_hint",
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        payload: {
          userId: user.id,
          to: user.email,
          template: "provider_hint",
          siteName: params.siteName,
          contactEmail: params.contactEmail,
          appUrl: params.appUrl,
          timezone: params.timezone ?? "Asia/Shanghai",
        },
      });
      await client.query("COMMIT");
      return { accepted: true, message: GENERIC_FORGOT_MESSAGE };
    }

    await invalidateOpenChallengesForUser({
      kind: "reset_password",
      userId: user.id,
      now,
      client,
    });

    const challenge = await createAuthChallenge({
      kind: "reset_password",
      userId: user.id,
      epoch: user.auth_epoch,
      payload: {
        emailKey: user.email_key,
      },
      ttlMs: RESET_PASSWORD_TTL_MS,
      now,
      client,
    });

    await enqueueMailJob(client, {
      eventKey: `reset_password:${challenge.id}`,
      template: "reset_password",
      expiresAt: challenge.expiresAt,
      payload: {
        userId: user.id,
        to: user.email,
        template: "reset_password",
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
    return { accepted: true, message: GENERIC_FORGOT_MESSAGE };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 确认密码重置（docs/03-auth.md）：
 * - 单次消费 30m 令牌（并发双击仅一次成功）
 * - 同事务作废其他重置令牌、更新密码、撤销全部会话（递增 auth_epoch）、发 security_changed
 * - 不自动登录、不解除封禁限制
 */
export async function confirmPasswordReset(params: {
  rawToken: string;
  newPassword: string;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ ok: true }> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();

  // 先预校验哈希耗时放在事务外（避免并发等待持锁超时）
  const hashed = await hashPassword(params.newPassword);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const challenge = await consumeAuthChallengeByToken<{ emailKey?: string }>(
      params.rawToken,
      "reset_password",
      { now, client },
    );
    if (!challenge.userId) {
      throw new AppError("TOKEN_EXPIRED", { message: "重置链接无效或已过期" });
    }

    const userRes = await client.query<{
      id: string;
      username: string;
      email: string;
      email_key: string;
      auth_epoch: number;
      status: string;
    }>(
      `SELECT "id"::text, "username", "email", "email_key", "auth_epoch", "status"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [challenge.userId],
    );
    const user = userRes.rows[0];
    if (!user || user.status === "erased" || user.status === "closing") {
      throw new AppError("TOKEN_EXPIRED", { message: "重置链接已失效" });
    }
    if (challenge.epoch !== null && user.auth_epoch !== challenge.epoch) {
      throw new AppError("TOKEN_EXPIRED", { message: "重置链接已因安全变更失效" });
    }
    if (challenge.payload?.emailKey && challenge.payload.emailKey !== user.email_key) {
      throw new AppError("TOKEN_EXPIRED", { message: "账号邮箱已变更，请重新申请" });
    }

    // 二次校验密码不得与用户名/邮箱相似
    await hashPassword(params.newPassword, {
      username: user.username,
      email: user.email_key,
    });

    await client.query(
      `UPDATE "users" SET "password_hash" = $2, "updated_at" = $3 WHERE "id" = $1`,
      [user.id, hashed, now],
    );

    // 作废所有未使用的重置令牌
    await invalidateOpenChallengesForUser({
      kind: "reset_password",
      userId: user.id,
      now,
      client,
    });

    // 撤销全部设备会话并递增 auth_epoch（不自动登录）
    await revokeAllSessions(user.id, { now, client });

    await enqueueMailJob(client, {
      eventKey: `security_changed:reset:${challenge.id}`,
      template: "security_changed",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      payload: {
        userId: user.id,
        to: user.email,
        template: "security_changed",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: {
          action: "密码重置",
          time: formatEventTime(now, params.timezone),
        },
      },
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
 * 纯第三方账号申请首次设置密码确认邮件（POST /api/auth/password/setup）。
 * 要求近期认证（5 分钟 elevated_at）。
 */
export async function requestPasswordSetup(params: {
  session: AuthenticatedSession;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ accepted: true; message: string }> {
  if (!params.session.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "请先完成 5 分钟内身份再认证后再申请设置密码",
    });
  }
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      email: string;
      password_hash: string | null;
      auth_epoch: number;
    }>(
      `SELECT "id"::text, "email", "password_hash", "auth_epoch"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.session.user.id],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHORIZED", { message: "账号不存在" });
    }
    if (user.password_hash) {
      throw new AppError("IDENTITY_CONFLICT", {
        message: "当前账号已设置密码，请直接使用修改密码功能",
      });
    }

    await invalidateOpenChallengesForUser({
      kind: "setup_password",
      userId: user.id,
      now,
      client,
    });

    const challenge = await createAuthChallenge({
      kind: "setup_password",
      userId: user.id,
      epoch: user.auth_epoch,
      ttlMs: SETUP_PASSWORD_TTL_MS,
      now,
      client,
    });

    await enqueueMailJob(client, {
      eventKey: `setup_password:${challenge.id}`,
      template: "setup_password",
      expiresAt: challenge.expiresAt,
      payload: {
        userId: user.id,
        to: user.email,
        template: "setup_password",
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
    return {
      accepted: true,
      message: "已发送确认邮件至当前绑定邮箱，请在 30 分钟内完成设置。",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 修改密码或完成首次设密（POST /api/auth/password/change）：
 * - 要求近期认证（5m elevated_at）
 * - 纯第三方首次设密必须携带有效 setup_password token
 * - 完成后全端撤销会话并发 security_changed 告警
 */
export async function changeOrSetupPassword(params: {
  session: AuthenticatedSession;
  newPassword: string;
  setupToken?: string;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ ok: true }> {
  if (!params.session.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "修改或设置密码需要 5 分钟内完成近期认证",
    });
  }
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const hashed = await hashPassword(params.newPassword, {
    username: params.session.user.username,
  });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      username: string;
      email: string;
      email_key: string;
      password_hash: string | null;
      auth_epoch: number;
    }>(
      `SELECT "id"::text, "username", "email", "email_key", "password_hash", "auth_epoch"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.session.user.id],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHORIZED", { message: "账号不存在" });
    }

    const isInitialSetup = !user.password_hash;
    if (isInitialSetup) {
      if (!params.setupToken) {
        throw new AppError("FORBIDDEN", {
          message: "首次设置密码需通过确认邮件中的令牌完成",
        });
      }
      const consumed = await consumeAuthChallengeByToken(
        params.setupToken,
        "setup_password",
        { now, client },
      );
      if (consumed.userId !== user.id) {
        throw new AppError("TOKEN_EXPIRED", { message: "确认令牌与当前账号不匹配" });
      }
    }

    await client.query(
      `UPDATE "users" SET "password_hash" = $2, "updated_at" = $3 WHERE "id" = $1`,
      [user.id, hashed, now],
    );

    await revokeAllSessions(user.id, { now, client });

    await enqueueMailJob(client, {
      eventKey: `security_changed:pwd:${user.id}:${now.getTime()}`,
      template: "security_changed",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      payload: {
        userId: user.id,
        to: user.email,
        template: "security_changed",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: {
          action: isInitialSetup ? "首次设置登录密码" : "修改登录密码",
          time: formatEventTime(now, params.timezone),
        },
      },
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
 * 申请更换邮箱（POST /api/auth/email/change）：
 * - 要求近期认证（5m elevated_at）
 * - 向新地址发送 30m 确认邮件（change_email）
 * - 向旧地址发送即时告警邮件（change_warning）
 */
export async function requestEmailChange(params: {
  session: AuthenticatedSession;
  newEmail: string;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ accepted: true; message: string }> {
  if (!params.session.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "更换邮箱需要 5 分钟内完成近期认证",
    });
  }
  const normalized = normalizeEmailAddress(params.newEmail);
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      email: string;
      email_key: string;
      auth_epoch: number;
    }>(
      `SELECT "id"::text, "email", "email_key", "auth_epoch"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.session.user.id],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHORIZED", { message: "账号不存在" });
    }
    if (user.email_key === normalized.key) {
      throw new AppError("VALIDATION_ERROR", {
        message: "新邮箱与当前邮箱相同",
        details: { field: "email" },
      });
    }

    const occupied = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "email_key" = $1`,
      [normalized.key],
    );
    if (occupied.rows[0]) {
      throw new AppError("IDENTITY_CONFLICT", {
        message: "该邮箱已被其他账号使用",
      });
    }

    await invalidateOpenChallengesForUser({
      kind: "change_email",
      userId: user.id,
      now,
      client,
    });

    const challenge = await createAuthChallenge({
      kind: "change_email",
      userId: user.id,
      epoch: user.auth_epoch,
      payload: {
        newEmail: normalized.original,
        newEmailKey: normalized.key,
        oldEmailKey: user.email_key,
      },
      ttlMs: CHANGE_EMAIL_TTL_MS,
      now,
      client,
    });

    // 向新地址发送 30m 确认邮件
    await enqueueMailJob(client, {
      eventKey: `change_email:${challenge.id}`,
      template: "change_email",
      expiresAt: challenge.expiresAt,
      payload: {
        userId: user.id,
        to: normalized.original,
        template: "change_email",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: {
          token: challenge.rawToken,
        },
      },
    });

    // 向旧地址发送即时告警邮件
    await enqueueMailJob(client, {
      eventKey: `change_warning:${challenge.id}`,
      template: "change_warning",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      payload: {
        userId: user.id,
        to: user.email,
        template: "change_warning",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: {
          time: formatEventTime(now, params.timezone),
        },
      },
    });

    await client.query("COMMIT");
    return {
      accepted: true,
      message: "确认邮件已发送至新邮箱，同时已向旧邮箱发送安全提醒。",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 确认更换邮箱（POST /api/auth/email/confirm）：
 * - 复查唯一性与 epoch/旧邮箱版本
 * - 更新邮箱、全端撤销会话
 * - 向新旧地址发送安全变更通知
 */
export async function confirmEmailChange(params: {
  rawToken: string;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ ok: true }> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const challenge = await consumeAuthChallengeByToken<{
      newEmail?: string;
      newEmailKey?: string;
      oldEmailKey?: string;
    }>(params.rawToken, "change_email", { now, client });

    if (!challenge.userId || !challenge.payload?.newEmail || !challenge.payload?.newEmailKey) {
      throw new AppError("TOKEN_EXPIRED", { message: "换邮确认链接无效或已过期" });
    }

    const userRes = await client.query<{
      id: string;
      email: string;
      email_key: string;
      auth_epoch: number;
    }>(
      `SELECT "id"::text, "email", "email_key", "auth_epoch"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [challenge.userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("TOKEN_EXPIRED", { message: "账号不存在或已停用" });
    }
    if (challenge.epoch !== null && user.auth_epoch !== challenge.epoch) {
      throw new AppError("TOKEN_EXPIRED", { message: "账号安全状态已变更，请重新发起换邮" });
    }
    if (challenge.payload.oldEmailKey && user.email_key !== challenge.payload.oldEmailKey) {
      throw new AppError("TOKEN_EXPIRED", { message: "原邮箱已发生变化，请重新发起" });
    }

    const conflict = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "email_key" = $1 AND "id" <> $2`,
      [challenge.payload.newEmailKey, user.id],
    );
    if (conflict.rows[0]) {
      throw new AppError("IDENTITY_CONFLICT", { message: "新邮箱已被其他账号占用" });
    }

    const oldEmail = user.email;
    await client.query(
      `UPDATE "users"
       SET "email" = $2, "email_key" = $3, "verified_at" = $4, "updated_at" = $4
       WHERE "id" = $1`,
      [user.id, challenge.payload.newEmail, challenge.payload.newEmailKey, now],
    );

    // 完成后全端撤销会话
    await revokeAllSessions(user.id, { now, client });

    const timeStr = formatEventTime(now, params.timezone);
    // 向旧邮箱与新邮箱均发送完成提醒
    await enqueueMailJob(client, {
      eventKey: `security_changed:email_old:${challenge.id}`,
      template: "security_changed",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      payload: {
        userId: user.id,
        to: oldEmail,
        template: "security_changed",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: { action: "更换绑定邮箱", time: timeStr },
      },
    });
    await enqueueMailJob(client, {
      eventKey: `security_changed:email_new:${challenge.id}`,
      template: "security_changed",
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      payload: {
        userId: user.id,
        to: challenge.payload.newEmail,
        template: "security_changed",
        siteName: params.siteName,
        contactEmail: params.contactEmail,
        appUrl: params.appUrl,
        timezone: params.timezone ?? "Asia/Shanghai",
        variables: { action: "更换绑定邮箱", time: timeStr },
      },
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
