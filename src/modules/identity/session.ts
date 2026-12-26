import crypto from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { generateToken, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import type { UserRole, UserStatus } from "@/contracts/auth";

export type DbQueryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

/** 普通用户会话超时：空闲 7 天、绝对 30 天 */
export const USER_IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
export const USER_ABSOLUTE_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;

/** 管理角色（moderator/admin/owner）或已提权会话超时：空闲 20 分钟、绝对 8 小时 */
export const ADMIN_IDLE_TIMEOUT_MS = 20 * 60 * 1000;
export const ADMIN_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;

/** 滑动续期最小粒度：5 分钟 */
export const SESSION_SLIDE_GRANULARITY_MS = 5 * 60 * 1000;

/** 近期再认证（提权）有效期：5 分钟 */
export const ELEVATION_WINDOW_MS = 5 * 60 * 1000;

/** 会话令牌随机字节数：32 字节 CSPRNG -> 43 字符 base64url */
export const SESSION_TOKEN_BYTES = 32;

const MAX_AGENT_LABEL_LEN = 128;

export function isPrivilegedRole(role: string): boolean {
  return role === "moderator" || role === "admin" || role === "owner";
}

export function generateSessionToken(): string {
  return generateToken(SESSION_TOKEN_BYTES);
}

/**
 * PG 仅存会话令牌的 SHA-256 摘要（docs/03-auth.md）。
 */
export function hashSessionToken(rawToken: string): string {
  return hashToken(rawToken);
}

export function sanitizeAgentLabel(raw: string | null | undefined): string {
  if (!raw) return "Unknown Device";
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!cleaned) return "Unknown Device";
  return cleaned.slice(0, MAX_AGENT_LABEL_LEN);
}

export interface SessionWindow {
  idleMs: number;
  absoluteMs: number;
  expiresAt: Date;
  absoluteAt: Date;
}

/**
 * 按角色与提权状态计算会话空闲超时与绝对截止时间。
 * expiresAt 绝不超过 absoluteAt。
 */
export function computeSessionWindow(params: {
  role: UserRole;
  elevated: boolean;
  now: Date;
  existingAbsoluteAt?: Date;
  sessionCreatedAt?: Date;
}): SessionWindow {
  const shortWindow = isPrivilegedRole(params.role) || params.elevated;
  const idleMs = shortWindow ? ADMIN_IDLE_TIMEOUT_MS : USER_IDLE_TIMEOUT_MS;
  const absoluteMs = shortWindow ? ADMIN_ABSOLUTE_TIMEOUT_MS : USER_ABSOLUTE_TIMEOUT_MS;

  const baseForAbsolute = params.sessionCreatedAt ?? params.now;
  const maxAllowedAbsolute = new Date(baseForAbsolute.getTime() + absoluteMs);
  const absoluteAt = params.existingAbsoluteAt
    ? new Date(Math.min(params.existingAbsoluteAt.getTime(), maxAllowedAbsolute.getTime()))
    : maxAllowedAbsolute;

  const expiresAt = new Date(Math.min(params.now.getTime() + idleMs, absoluteAt.getTime()));
  return { idleMs, absoluteMs, expiresAt, absoluteAt };
}

/**
 * 判断是否到达 5 分钟滑动续期粒度。
 */
export function shouldSlideSession(params: {
  seenAt: Date;
  expiresAt: Date;
  absoluteAt: Date;
  now: Date;
}): boolean {
  if (params.expiresAt.getTime() >= params.absoluteAt.getTime()) {
    return false;
  }
  return params.now.getTime() - params.seenAt.getTime() >= SESSION_SLIDE_GRANULARITY_MS;
}

/**
 * 校验会话是否处于近期认证（提权）窗口内（默认 5 分钟）。
 */
export function isRecentlyElevated(
  session: { elevatedAt: Date | null } | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!session?.elevatedAt) return false;
  const elapsed = now.getTime() - session.elevatedAt.getTime();
  // 容忍极小（1 秒）时钟抖动，拒绝明显未来时间。
  return elapsed >= -1_000 && elapsed <= ELEVATION_WINDOW_MS;
}

export interface SessionRecord {
  id: string;
  userId: string;
  epoch: number;
  seenAt: Date;
  expiresAt: Date;
  absoluteAt: Date;
  revokedAt: Date | null;
  agentLabel: string;
  elevatedAt: Date | null;
  createdAt: Date;
}

export interface AuthenticatedSession {
  session: SessionRecord;
  user: {
    id: string;
    username: string;
    displayName: string;
    role: UserRole;
    status: UserStatus;
    authEpoch: number;
    mfaEnabled: boolean;
  };
  recentlyElevated: boolean;
}

export interface CreateSessionInput {
  userId: string;
  agentLabel?: string | null;
  elevated?: boolean;
  now?: Date;
  client?: DbQueryable;
}

export interface CreateSessionResult {
  rawToken: string;
  session: SessionRecord;
}

interface JoinedSessionRow {
  session_id: string;
  user_id: string;
  epoch: number;
  seen_at: Date;
  expires_at: Date;
  absolute_at: Date;
  revoked_at: Date | null;
  agent_label: string;
  elevated_at: Date | null;
  session_created_at: Date;
  username: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  auth_epoch: number;
  mfa_enabled: boolean;
}

/**
 * 创建新会话：实时查询 PG users 获取最新 role/status/auth_epoch，
 * 浏览器持 32 字节随机 base64url 令牌，数据库仅存 SHA-256 摘要。
 */
export async function createSession(
  input: CreateSessionInput,
): Promise<CreateSessionResult> {
  const db = input.client ?? getAppPool();
  const now = input.now ?? new Date();

  const userRes = await db.query<{
    id: string;
    role: UserRole;
    status: UserStatus;
    auth_epoch: number;
  }>(
    `SELECT "id"::text, "role", "status", "auth_epoch"
     FROM "users"
     WHERE "id" = $1`,
    [input.userId],
  );
  const user = userRes.rows[0];
  if (!user || user.status === "erased" || user.status === "closing") {
    throw new AppError("UNAUTHORIZED", { message: "账号不存在或已停用" });
  }
  if (user.status === "banned") {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "账号已被封禁，无法创建会话" });
  }

  const elevated = Boolean(input.elevated);
  const window = computeSessionWindow({
    role: user.role,
    elevated,
    now,
  });

  const rawToken = generateSessionToken();
  const digest = hashSessionToken(rawToken);
  const agentLabel = sanitizeAgentLabel(input.agentLabel);
  const elevatedAt = elevated ? now : null;

  const insertRes = await db.query<{
    id: string;
    user_id: string;
    epoch: number;
    seen_at: Date;
    expires_at: Date;
    absolute_at: Date;
    revoked_at: Date | null;
    agent_label: string;
    elevated_at: Date | null;
    created_at: Date;
  }>(
    `INSERT INTO "user_sessions"
       ("user_id", "digest", "epoch", "seen_at", "expires_at", "absolute_at",
        "revoked_at", "agent_label", "elevated_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, $4, $4)
     RETURNING
       "id"::text, "user_id"::text, "epoch", "seen_at", "expires_at", "absolute_at",
       "revoked_at", "agent_label", "elevated_at", "created_at"`,
    [
      user.id,
      digest,
      user.auth_epoch,
      now,
      window.expiresAt,
      window.absoluteAt,
      agentLabel,
      elevatedAt,
    ],
  );

  const row = insertRes.rows[0]!;
  return {
    rawToken,
    session: {
      id: row.id,
      userId: row.user_id,
      epoch: row.epoch,
      seenAt: row.seen_at,
      expiresAt: row.expires_at,
      absoluteAt: row.absolute_at,
      revokedAt: row.revoked_at,
      agentLabel: row.agent_label,
      elevatedAt: row.elevated_at,
      createdAt: row.created_at,
    },
  };
}

export interface AuthenticateSessionOptions {
  now?: Date;
  touch?: boolean;
  client?: DbQueryable;
}

/**
 * 实时查 PG 校验会话令牌：
 * - 绝不通过 Redis 缓存认证结果，确保撤销/改密/递增 auth_epoch 毫秒级生效。
 * - 校验 revoked_at IS NULL、expires_at > now、absolute_at > now、epoch === users.auth_epoch、users.status。
 * - 按 5 分钟粒度滑动续期且不越过 absolute_at。
 */
export async function authenticateSession(
  rawToken: string | null | undefined,
  options: AuthenticateSessionOptions = {},
): Promise<AuthenticatedSession | null> {
  if (!rawToken || !/^[A-Za-z0-9_-]{32,256}$/.test(rawToken)) {
    return null;
  }

  const db = options.client ?? getAppPool();
  const now = options.now ?? new Date();
  const digest = hashSessionToken(rawToken);

  const res = await db.query<JoinedSessionRow>(
    `SELECT
       s."id"::text AS session_id,
       s."user_id"::text AS user_id,
       s."epoch",
       s."seen_at",
       s."expires_at",
       s."absolute_at",
       s."revoked_at",
       s."agent_label",
       s."elevated_at",
       s."created_at" AS session_created_at,
       u."username",
       u."display_name",
       u."role",
       u."status",
       u."auth_epoch",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "user_sessions" s
     INNER JOIN "users" u ON u."id" = s."user_id"
     WHERE s."digest" = $1`,
    [digest],
  );

  const row = res.rows[0];
  if (!row) return null;

  // 常量时间二次比对摘要语义（已按 unique index 命中，确保无效态直接拒绝）
  if (row.revoked_at !== null) return null;
  if (row.expires_at.getTime() <= now.getTime()) return null;
  if (row.absolute_at.getTime() <= now.getTime()) return null;
  if (row.epoch !== row.auth_epoch) return null;
  if (row.status === "erased" || row.status === "closing" || row.status === "banned") {
    return null;
  }

  // 纵深防御：若角色或提权态属于短超时范畴，确保即使库中历史行未截断也不越界。
  const effectiveWindow = computeSessionWindow({
    role: row.role,
    elevated: row.elevated_at !== null,
    now,
    existingAbsoluteAt: row.absolute_at,
    sessionCreatedAt: row.session_created_at,
  });

  if (effectiveWindow.absoluteAt.getTime() <= now.getTime()) {
    return null;
  }

  // 若旧 expires_at 超过了短窗口允许的最大空闲上限，则按较严格者生效。
  const maxIdleFromSeen = new Date(
    Math.min(
      row.seen_at.getTime() + effectiveWindow.idleMs,
      effectiveWindow.absoluteAt.getTime(),
    ),
  );
  if (maxIdleFromSeen.getTime() <= now.getTime()) {
    return null;
  }

  let seenAt = row.seen_at;
  let expiresAt = new Date(Math.min(row.expires_at.getTime(), effectiveWindow.absoluteAt.getTime()));
  let absoluteAt = effectiveWindow.absoluteAt;

  const shouldTouch = options.touch !== false;
  if (
    shouldTouch &&
    shouldSlideSession({ seenAt: row.seen_at, expiresAt, absoluteAt, now })
  ) {
    const nextExpiresAt = effectiveWindow.expiresAt;
    const upd = await db.query<{
      seen_at: Date;
      expires_at: Date;
      absolute_at: Date;
    }>(
      `UPDATE "user_sessions"
       SET "seen_at" = $2,
           "expires_at" = $3,
           "absolute_at" = $4,
           "updated_at" = $2
       WHERE "id" = $1
         AND "revoked_at" IS NULL
         AND "epoch" = $5
       RETURNING "seen_at", "expires_at", "absolute_at"`,
      [row.session_id, now, nextExpiresAt, absoluteAt, row.auth_epoch],
    );
    if (!upd.rows[0]) {
      // 并发下已被撤销或 auth_epoch 已递增，立即拒绝
      return null;
    }
    seenAt = upd.rows[0].seen_at;
    expiresAt = upd.rows[0].expires_at;
    absoluteAt = upd.rows[0].absolute_at;
  }

  const session: SessionRecord = {
    id: row.session_id,
    userId: row.user_id,
    epoch: row.epoch,
    seenAt,
    expiresAt,
    absoluteAt,
    revokedAt: row.revoked_at,
    agentLabel: row.agent_label,
    elevatedAt: row.elevated_at,
    createdAt: row.session_created_at,
  };

  return {
    session,
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      status: row.status,
      authEpoch: row.auth_epoch,
      mfaEnabled: Boolean(row.mfa_enabled),
    },
    recentlyElevated: isRecentlyElevated(session, now),
  };
}

export interface RotateSessionInput {
  sessionId: string;
  userId: string;
  agentLabel?: string | null;
  elevate?: boolean;
  now?: Date;
  client?: PoolClient;
}

/**
 * 轮转会话：同事务撤销旧会话行并签发全新 digest（用于登录、提权、权限变更、恢复后）。
 */
export async function rotateSession(
  input: RotateSessionInput,
): Promise<CreateSessionResult> {
  const ownClient = !input.client;
  const client = input.client ?? (await getAppPool().connect());
  const now = input.now ?? new Date();

  try {
    if (ownClient) await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      role: UserRole;
      status: UserStatus;
      auth_epoch: number;
    }>(
      `SELECT "id"::text, "role", "status", "auth_epoch"
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [input.userId],
    );
    const user = userRes.rows[0];
    if (!user || user.status === "erased" || user.status === "closing" || user.status === "banned") {
      throw new AppError("UNAUTHORIZED", { message: "账号状态不允许轮转会话" });
    }

    const revoked = await client.query<{
      agent_label: string;
      elevated_at: Date | null;
    }>(
      `UPDATE "user_sessions"
       SET "revoked_at" = $3, "updated_at" = $3
       WHERE "id" = $1
         AND "user_id" = $2
         AND "revoked_at" IS NULL
       RETURNING "agent_label", "elevated_at"`,
      [input.sessionId, input.userId, now],
    );
    if (!revoked.rows[0]) {
      throw new AppError("UNAUTHORIZED", { message: "原会话不存在或已失效" });
    }

    const elevated = input.elevate === true;
    const elevatedAt = elevated ? now : null;
    const window = computeSessionWindow({
      role: user.role,
      elevated,
      now,
    });

    const rawToken = generateSessionToken();
    const digest = hashSessionToken(rawToken);
    const agentLabel = sanitizeAgentLabel(input.agentLabel ?? revoked.rows[0].agent_label);

    const inserted = await client.query<{
      id: string;
      user_id: string;
      epoch: number;
      seen_at: Date;
      expires_at: Date;
      absolute_at: Date;
      revoked_at: Date | null;
      agent_label: string;
      elevated_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO "user_sessions"
         ("user_id", "digest", "epoch", "seen_at", "expires_at", "absolute_at",
          "revoked_at", "agent_label", "elevated_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, $4, $4)
       RETURNING
         "id"::text, "user_id"::text, "epoch", "seen_at", "expires_at", "absolute_at",
         "revoked_at", "agent_label", "elevated_at", "created_at"`,
      [
        user.id,
        digest,
        user.auth_epoch,
        now,
        window.expiresAt,
        window.absoluteAt,
        agentLabel,
        elevatedAt,
      ],
    );

    if (ownClient) await client.query("COMMIT");

    const row = inserted.rows[0]!;
    return {
      rawToken,
      session: {
        id: row.id,
        userId: row.user_id,
        epoch: row.epoch,
        seenAt: row.seen_at,
        expiresAt: row.expires_at,
        absoluteAt: row.absolute_at,
        revokedAt: row.revoked_at,
        agentLabel: row.agent_label,
        elevatedAt: row.elevated_at,
        createdAt: row.created_at,
      },
    };
  } catch (err) {
    if (ownClient) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

/**
 * 单设备即时撤销会话。
 */
export async function revokeSession(
  sessionId: string,
  userId: string,
  options: { now?: Date; client?: DbQueryable } = {},
): Promise<boolean> {
  const db = options.client ?? getAppPool();
  const now = options.now ?? new Date();
  const res = await db.query(
    `UPDATE "user_sessions"
     SET "revoked_at" = $3, "updated_at" = $3
     WHERE "id" = $1
       AND "user_id" = $2
       AND "revoked_at" IS NULL`,
    [sessionId, userId, now],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * 全端撤销会话：同事务递增 users.auth_epoch 并撤销该用户全部活跃会话行。
 */
export async function revokeAllSessions(
  userId: string,
  options: { now?: Date; client?: PoolClient } = {},
): Promise<{ authEpoch: number; revokedCount: number }> {
  const ownClient = !options.client;
  const client = options.client ?? (await getAppPool().connect());
  const now = options.now ?? new Date();

  try {
    if (ownClient) await client.query("BEGIN");

    const epochRes = await client.query<{ auth_epoch: number }>(
      `UPDATE "users"
       SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2
       WHERE "id" = $1
       RETURNING "auth_epoch"`,
      [userId, now],
    );
    if (!epochRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "用户不存在" });
    }

    const revRes = await client.query(
      `UPDATE "user_sessions"
       SET "revoked_at" = $2, "updated_at" = $2
       WHERE "user_id" = $1 AND "revoked_at" IS NULL`,
      [userId, now],
    );

    if (ownClient) await client.query("COMMIT");
    return {
      authEpoch: epochRes.rows[0].auth_epoch,
      revokedCount: revRes.rowCount ?? 0,
    };
  } catch (err) {
    if (ownClient) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

/**
 * 辅助：生成恒定长度的随机 SHA-256 占位，供测试或外部比对使用。
 */
export function isValidSessionDigest(digest: string): boolean {
  return /^[0-9a-f]{64}$/.test(digest);
}

/**
 * 辅助：安全比较两个字符串（防时序探测）。
 */
export function constantTimeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
