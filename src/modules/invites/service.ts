import crypto from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { enqueueMailJob } from "@/modules/mail";
import { hasActiveInviteFreeze } from "@/modules/moderation/sandbox";
import {
  INVITE_HINT_TTL_MS,
  VERIFY_EMAIL_TTL_MS,
  createAuthChallenge,
  invalidateOpenChallengesByEmailHash,
  normalizeEmailAddress,
} from "@/modules/identity/pending";
import type { DbQueryable } from "@/modules/identity/session";

/** 邀请码最小随机熵：16 字节 = 128 位随机值 */
export const INVITE_CODE_BYTES = 16;
export const PERSONAL_INVITE_MONTHLY_LIMIT = 3;
export const PERSONAL_INVITE_TTL_DAYS = 7;
export const PERSONAL_INVITE_MIN_ACCOUNT_DAYS = 30;
export const PERSONAL_INVITE_MIN_LIKES = 10;
export const WAITLIST_DECLINED_COOLDOWN_DAYS = 30;

export function generateInviteCode(): string {
  // 16 字节 CSPRNG -> 26 位可读无歧义 base32/base64url（≥128 位熵）
  return crypto.randomBytes(INVITE_CODE_BYTES).toString("base64url");
}

export function hashInviteCode(rawCode: string): string {
  return hashToken(`invite:${rawCode.trim()}`);
}

/**
 * 按指定站点时区计算自然月键（如 "2026-12"）。
 */
export function currentMonthKeyInTimezone(
  now: Date = new Date(),
  timezone = "Asia/Shanghai",
): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
    });
    const parts = formatter.formatToParts(now);
    const year = parts.find((p) => p.type === "year")?.value ?? String(now.getUTCFullYear());
    const month = parts.find((p) => p.type === "month")?.value ?? String(now.getUTCMonth() + 1).padStart(2, "0");
    return `${year}-${month}`;
  } catch {
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  }
}

export interface InviteSummary {
  id: string;
  status: "active" | "used" | "revoked" | "expired";
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  emailBound: boolean;
  remainingUses: number;
}

export interface InspectInviteResult {
  valid: boolean;
  reason?: "NOT_FOUND" | "REVOKED" | "EXPIRED" | "EXHAUSTED";
  id?: string;
  expiresAt?: string;
  remainingUses?: number;
  emailBound?: boolean;
}

/**
 * 只读检查邀请码有效性（GET /invite/[code] 绝不核销、不写入）。
 */
export async function inspectInviteCode(
  rawCode: string,
  options: { now?: Date; client?: DbQueryable } = {},
): Promise<InspectInviteResult> {
  const trimmed = rawCode.trim();
  if (trimmed.length < 4 || trimmed.length > 128) {
    return { valid: false, reason: "NOT_FOUND" };
  }
  const db = options.client ?? getAppPool();
  const now = options.now ?? new Date();
  const codeHash = hashInviteCode(trimmed);

  const res = await db.query<{
    id: string;
    status: string;
    max_uses: number;
    used_count: number;
    email_hash: string | null;
    expires_at: Date;
  }>(
    `SELECT "id"::text, "status", "max_uses", "used_count", "email_hash", "expires_at"
     FROM "invites"
     WHERE "code_hash" = $1`,
    [codeHash],
  );
  const row = res.rows[0];
  if (!row) return { valid: false, reason: "NOT_FOUND" };
  if (row.status === "revoked") return { valid: false, reason: "REVOKED" };
  if (row.expires_at.getTime() <= now.getTime()) return { valid: false, reason: "EXPIRED" };
  if (row.status !== "active" || row.used_count >= row.max_uses) {
    return { valid: false, reason: "EXHAUSTED" };
  }
  return {
    valid: true,
    id: row.id,
    expiresAt: row.expires_at.toISOString(),
    remainingUses: Math.max(0, row.max_uses - row.used_count),
    emailBound: row.email_hash !== null,
  };
}

/**
 * 显式 POST /api/invites/validate：校验邀请码并建立 15 分钟 HttpOnly 线索（绝不提前扣码）。
 */
export async function validateAndCreateInviteHint(params: {
  rawCode: string;
  browserHash: string;
  now?: Date;
  client?: DbQueryable;
}): Promise<{ hintToken: string; inviteId: string; expiresAt: Date }> {
  const inspected = await inspectInviteCode(params.rawCode, {
    now: params.now,
    client: params.client,
  });
  if (!inspected.valid || !inspected.id) {
    throw new AppError("INVITE_INVALID", {
      message: "邀请码无效、已过期或已达使用上限",
    });
  }
  const challenge = await createAuthChallenge({
    kind: "invite_hint",
    browserHash: params.browserHash,
    payload: {
      inviteId: inspected.id,
      codeHash: hashInviteCode(params.rawCode),
    },
    ttlMs: INVITE_HINT_TTL_MS,
    now: params.now,
    client: params.client,
  });
  return {
    hintToken: challenge.rawToken,
    inviteId: inspected.id,
    expiresAt: challenge.expiresAt,
  };
}

/**
 * 创建个人邀请码（docs/04-onboarding.md）：
 * - 注册满 30 日
 * - 获赞 >= 10
 * - 账号状态正常（active）且信誉 >= 0
 * - 每自然月（按站点时区）最多 3 枚（invite_quotas 月份行锁）
 * - 每枚 1 次、7 日有效；明文仅创建时返回一次，DB 只存摘要
 */
export async function createPersonalInvite(params: {
  userId: string;
  email?: string;
  timezone?: string;
  siteName?: string;
  appUrl?: string;
  contactEmail?: string;
  monthlyLimit?: number;
  inviteDays?: number;
  now?: Date;
  pool?: Pool;
}): Promise<{
  invite: InviteSummary & { code: string };
  remainingMonthlyQuota: number;
}> {
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const monthlyLimit = params.monthlyLimit ?? PERSONAL_INVITE_MONTHLY_LIMIT;
  const inviteDays = params.inviteDays ?? PERSONAL_INVITE_TTL_DAYS;
  const timezone = params.timezone ?? "Asia/Shanghai";
  const monthKey = currentMonthKeyInTimezone(now, timezone);

  const normalizedTarget = params.email ? normalizeEmailAddress(params.email) : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      username: string;
      display_name: string;
      status: string;
      reputation: number;
      received_likes: number;
      created_at: Date;
    }>(
      `SELECT "id"::text, "username", "display_name", "status", "reputation", "received_likes", "created_at"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.userId],
    );
    const user = userRes.rows[0];
    if (!user || user.status !== "active") {
      throw new AppError("FORBIDDEN", { message: "当前账号状态无法创建邀请码" });
    }
    const accountAgeDays = (now.getTime() - user.created_at.getTime()) / (24 * 60 * 60 * 1000);
    if (accountAgeDays < PERSONAL_INVITE_MIN_ACCOUNT_DAYS) {
      throw new AppError("FORBIDDEN", {
        message: `注册满 ${PERSONAL_INVITE_MIN_ACCOUNT_DAYS} 天后才可生成个人邀请码`,
      });
    }
    if (user.received_likes < PERSONAL_INVITE_MIN_LIKES) {
      throw new AppError("FORBIDDEN", {
        message: `累积获赞满 ${PERSONAL_INVITE_MIN_LIKES} 次后才可生成个人邀请码`,
      });
    }
    if (user.reputation < 0) {
      throw new AppError("FORBIDDEN", {
        message: "当前信誉异常，暂不可生成邀请码",
      });
    }
    const freeze = await hasActiveInviteFreeze(client, params.userId, now);
    if (freeze) {
      throw new AppError("FORBIDDEN", {
        message: "你的邀请发码权限当前处于冻结期，暂无法生成邀请码",
        details: {
          restrictionId: freeze.id,
          endsAt: freeze.endsAt ? freeze.endsAt.toISOString() : null,
        },
      });
    }

    // 锁定月份配额行（防并发超发月配额）
    await client.query(
      `INSERT INTO "invite_quotas" ("user_id", "month_key", "issued", "created_at", "updated_at")
       VALUES ($1, $2, 0, $3, $3)
       ON CONFLICT ("user_id", "month_key") DO NOTHING`,
      [params.userId, monthKey, now],
    );
    const quotaRes = await client.query<{ issued: number }>(
      `UPDATE "invite_quotas"
       SET "issued" = "issued" + 1, "updated_at" = $4
       WHERE "user_id" = $1
         AND "month_key" = $2
         AND "issued" < $3
       RETURNING "issued"`,
      [params.userId, monthKey, monthlyLimit, now],
    );
    if (!quotaRes.rows[0]) {
      throw new AppError("RATE_LIMITED", {
        message: `本月邀请码配额已用完（每月上限 ${monthlyLimit} 枚）`,
      });
    }

    const code = generateInviteCode();
    const codeHash = hashInviteCode(code);
    const expiresAt = new Date(now.getTime() + inviteDays * 24 * 60 * 60 * 1000);

    const ins = await client.query<{
      id: string;
      status: string;
      max_uses: number;
      used_count: number;
      email_hash: string | null;
      expires_at: Date;
    }>(
      `INSERT INTO "invites"
         ("code_hash", "creator_id", "status", "max_uses", "used_count", "email_hash",
          "expires_at", "batch_id", "created_at", "updated_at")
       VALUES ($1, $2, 'active', 1, 0, $3, $4, NULL, $5, $5)
       RETURNING "id"::text, "status", "max_uses", "used_count", "email_hash", "expires_at"`,
      [
        codeHash,
        params.userId,
        normalizedTarget ? normalizedTarget.emailHash : null,
        expiresAt,
        now,
      ],
    );
    const row = ins.rows[0]!;

    if (normalizedTarget && params.appUrl && params.siteName && params.contactEmail) {
      await enqueueMailJob(client, {
        eventKey: `invite_sent:${row.id}`,
        template: "invite_sent",
        expiresAt,
        payload: {
          to: normalizedTarget.original,
          template: "invite_sent",
          siteName: params.siteName,
          contactEmail: params.contactEmail,
          appUrl: params.appUrl,
          timezone,
          variables: {
            inviter: user.display_name || user.username,
            code,
            expiresAt: expiresAt.toISOString(),
          },
        },
      });
    }

    await client.query("COMMIT");
    return {
      invite: {
        id: row.id,
        code,
        status: "active",
        maxUses: row.max_uses,
        usedCount: row.used_count,
        expiresAt: row.expires_at.toISOString(),
        emailBound: row.email_hash !== null,
        remainingUses: Math.max(0, row.max_uses - row.used_count),
      },
      remainingMonthlyQuota: Math.max(0, monthlyLimit - quotaRes.rows[0].issued),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function listMyInvites(params: {
  userId: string;
  page: number;
  pageSize?: number;
  now?: Date;
  timezone?: string;
  monthlyLimit?: number;
  client?: DbQueryable;
}): Promise<{
  items: InviteSummary[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  monthlyUsed: number;
  monthlyLimit: number;
}> {
  const db = params.client ?? getAppPool();
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 20));
  const offset = (Math.max(1, params.page) - 1) * pageSize;
  const now = params.now ?? new Date();
  const monthKey = currentMonthKeyInTimezone(now, params.timezone ?? "Asia/Shanghai");

  const rowsRes = await db.query<{
    id: string;
    status: string;
    max_uses: number;
    used_count: number;
    email_hash: string | null;
    expires_at: Date;
  }>(
    `SELECT "id"::text, "status", "max_uses", "used_count", "email_hash", "expires_at"
     FROM "invites"
     WHERE "creator_id" = $1
     ORDER BY "created_at" DESC, "id" DESC
     LIMIT $2 OFFSET $3`,
    [params.userId, pageSize + 1, offset],
  );
  const quotaRes = await db.query<{ issued: number }>(
    `SELECT "issued" FROM "invite_quotas" WHERE "user_id" = $1 AND "month_key" = $2`,
    [params.userId, monthKey],
  );

  const hasMore = rowsRes.rows.length > pageSize;
  const slice = rowsRes.rows.slice(0, pageSize);
  const items: InviteSummary[] = slice.map((r) => {
    let status: InviteSummary["status"] = "active";
    if (r.status === "revoked") status = "revoked";
    else if (r.used_count >= r.max_uses || r.status === "used") status = "used";
    else if (r.expires_at.getTime() <= now.getTime()) status = "expired";
    return {
      id: r.id,
      status,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at.toISOString(),
      emailBound: r.email_hash !== null,
      remainingUses: status === "active" ? Math.max(0, r.max_uses - r.used_count) : 0,
    };
  });

  return {
    items,
    page: Math.max(1, params.page),
    pageSize,
    hasMore,
    monthlyUsed: quotaRes.rows[0]?.issued ?? 0,
    monthlyLimit: params.monthlyLimit ?? PERSONAL_INVITE_MONTHLY_LIMIT,
  };
}

/**
 * 撤销本人发出的邀请码（立即生效）。
 */
export async function revokeMyInvite(params: {
  userId: string;
  inviteId: string;
  now?: Date;
  client?: DbQueryable;
}): Promise<boolean> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();
  const res = await db.query(
    `UPDATE "invites"
     SET "status" = 'revoked', "updated_at" = $3
     WHERE "id" = $1
       AND "creator_id" = $2
       AND "status" = 'active'`,
    [params.inviteId, params.userId, now],
  );
  if ((res.rowCount ?? 0) === 0) {
    throw new AppError("NOT_FOUND", { message: "邀请码不存在或已无法撤销" });
  }
  return true;
}

/**
 * 申请候补（docs/04-onboarding.md）：
 * - 重复/已注册均返回同一泛化提示，不暴露是否已注册
 * - 拒绝后需满 30 日冷却期才可重新申请
 * - 发送 waitlist_verify 邮件，验证后才进入审核队列
 */
export async function submitWaitlistRequest(params: {
  email: string;
  reason: string;
  browserHash?: string | null;
  siteName: string;
  contactEmail: string;
  appUrl: string;
  timezone?: string;
  now?: Date;
  pool?: Pool;
}): Promise<{ accepted: true; message: string }> {
  const genericResponse = {
    accepted: true as const,
    message: "若该地址可用，我们会发送下一步确认邮件，请查收收件箱。",
  };

  const normalized = normalizeEmailAddress(params.email);
  const pool = params.pool ?? getAppPool();
  const now = params.now ?? new Date();
  const client: PoolClient = await pool.connect();

  try {
    await client.query("BEGIN");

    // 已注册用户：静默返回泛化提示
    const existingUser = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "users" WHERE "email_key" = $1`,
      [normalized.key],
    );
    if (existingUser.rows[0]) {
      await client.query("COMMIT");
      return genericResponse;
    }

    const existingWl = await client.query<{
      id: string;
      status: string;
      verified_at: Date | null;
      reviewed_at: Date | null;
    }>(
      `SELECT "id"::text, "status", "verified_at", "reviewed_at"
       FROM "waitlist"
       WHERE "email_key" = $1
       FOR UPDATE`,
      [normalized.key],
    );
    const wl = existingWl.rows[0];
    if (wl) {
      if (wl.status === "approved" || (wl.status === "pending" && wl.verified_at)) {
        await client.query("COMMIT");
        return genericResponse;
      }
      if (wl.status === "declined" && wl.reviewed_at) {
        const cooldownMs = WAITLIST_DECLINED_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
        if (now.getTime() - wl.reviewed_at.getTime() < cooldownMs) {
          // 冷却期内仍返回泛化提示，不暴露具体拒绝状态
          await client.query("COMMIT");
          return genericResponse;
        }
        await client.query(
          `UPDATE "waitlist"
           SET "reason" = $2,
               "status" = 'unverified',
               "verified_at" = NULL,
               "reviewer_id" = NULL,
               "reviewed_at" = NULL,
               "invite_id" = NULL,
               "updated_at" = $3
           WHERE "id" = $1`,
          [wl.id, params.reason.trim(), now],
        );
      } else {
        await client.query(
          `UPDATE "waitlist"
           SET "reason" = $2, "updated_at" = $3
           WHERE "id" = $1`,
          [wl.id, params.reason.trim(), now],
        );
      }
    } else {
      await client.query(
        `INSERT INTO "waitlist"
           ("email_key", "reason", "status", "verified_at", "created_at", "updated_at")
         VALUES ($1, $2, 'unverified', NULL, $3, $3)`,
        [normalized.key, params.reason.trim(), now],
      );
    }

    await invalidateOpenChallengesByEmailHash({
      kind: "waitlist_verify",
      emailHash: normalized.emailHash,
      now,
      client,
    });

    const challenge = await createAuthChallenge({
      kind: "waitlist_verify",
      browserHash: params.browserHash ?? null,
      stateHash: normalized.emailHash,
      payload: {
        email: normalized.original,
        emailKey: normalized.key,
      },
      ttlMs: VERIFY_EMAIL_TTL_MS,
      now,
      client,
    });

    await enqueueMailJob(client, {
      eventKey: `waitlist_verify:${challenge.id}`,
      template: "waitlist_verify",
      expiresAt: challenge.expiresAt,
      payload: {
        to: normalized.original,
        template: "waitlist_verify",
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
    return genericResponse;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 邀请处罚/冻结通知邮件入队辅助函数（optional: false 强制系统邮件）。
 * 供治理模块在执行 invite_freeze / 邀请复核决定时调用。
 */
export async function enqueueInvitePenaltyWarningMail(
  executor: DbQueryable,
  params: {
    userId: string;
    to: string;
    caseId: string;
    siteName?: string;
    contactEmail?: string;
    appUrl?: string;
    timezone?: string;
    expiresAt?: Date;
  },
) {
  if (!params.to || params.to.toLowerCase().endsWith("@erased.invalid")) {
    return null;
  }
  const expiresAt = params.expiresAt ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return enqueueMailJob(executor, {
    eventKey: `invite_penalty_warning:${params.caseId}:${params.userId}`,
    template: "invite_penalty_warning",
    expiresAt,
    payload: {
      userId: params.userId,
      to: params.to,
      template: "invite_penalty_warning",
      siteName: params.siteName ?? "OpenForum",
      contactEmail: params.contactEmail ?? "support@example.invalid",
      appUrl: params.appUrl ?? (process.env.APP_URL?.trim() || "http://127.0.0.1:3000"),
      timezone: params.timezone ?? "Asia/Shanghai",
      variables: {
        id: params.caseId,
      },
    },
  });
}
