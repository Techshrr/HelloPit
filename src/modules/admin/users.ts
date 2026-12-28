import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import type { UserRole, UserStatus } from "@/contracts/auth";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { maskEmailForDisplay, normalizeEmailAddress } from "@/modules/identity/pending";
import { revokeAllSessions } from "@/modules/identity/session";
import { grantBadgeSource, revokeBadgeSource } from "@/modules/tasks";
import { normalizePage, withPgTransaction, writeAdminAudit } from "./guard";

export interface AdminUserListItem {
  id: string;
  username: string;
  displayName: string;
  maskedEmail: string;
  role: UserRole;
  status: UserStatus;
  reputation: number;
  receivedLikes: number;
  mfaEnabled: boolean;
  createdAt: string;
}

export interface AdminUserDetailDto extends AdminUserListItem {
  bio: string | null;
  verifiedAt: string | null;
  sandboxUntil: string;
  activeSessionsCount: number;
  growth: {
    xp: number;
    level: number;
    actualTotal: number;
  };
  badges: Array<{
    id: string;
    slug: string;
    name: string;
    icon: string;
    color: string;
    system: boolean;
    grantedAt: string;
  }>;
  restrictions: Array<{
    id: string;
    caseId: string;
    categoryId: string | null;
    kind: string;
    startsAt: string;
    endsAt: string | null;
    revokedAt: string | null;
  }>;
}

/**
 * 成员检索（POST /api/admin/users/search）：
 * - 邮箱查询走 POST 请求体防止 URL 日志泄漏
 * - 若 query 包含 '@'，严格按规范化 email_key 精确匹配
 * - 默认全部掩码返回邮箱，严禁返回 password_hash/MFA/token
 */
export async function searchAdminUsers(params: {
  actor: AuthActor;
  query?: string;
  page?: number;
  pageSize?: number;
  requestId: string;
}): Promise<{
  items: AdminUserListItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "user:manage");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const q = params.query?.trim() ?? "";

  let whereSql = "";
  let values: unknown[] = [];
  let isEmailLookup = false;

  if (q.length > 0) {
    if (q.includes("@")) {
      isEmailLookup = true;
      const normalized = normalizeEmailAddress(q);
      whereSql = `WHERE u."email_key" = $1`;
      values = [normalized.key];
    } else {
      whereSql = `WHERE u."username" ILIKE $1 OR u."display_name" ILIKE $1`;
      values = [`%${q}%`];
    }
  }

  const pool = getAppPool();
  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "users" u ${whereSql}`,
      values,
    ),
    pool.query<{
      id: string;
      username: string;
      display_name: string;
      email: string;
      role: UserRole;
      status: UserStatus;
      reputation: number;
      received_likes: number;
      mfa_enabled: boolean;
      created_at: Date;
    }>(
      `SELECT
         u."id"::text,
         u."username",
         u."display_name",
         u."email",
         u."role",
         u."status",
         u."reputation",
         u."received_likes",
         EXISTS (
           SELECT 1 FROM "mfa_factors" m
           WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
         ) AS mfa_enabled,
         u."created_at"
       FROM "users" u
       ${whereSql}
       ORDER BY u."id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  if (isEmailLookup) {
    await writeAdminAudit(pool, {
      actorId: params.actor.id,
      action: "user.search.email",
      target: "users",
      maskedDiff: {
        emailHash: hashToken(`audit_search:${q.toLowerCase()}`).slice(0, 16),
        matched: Number(countRes.rows[0]?.total ?? "0"),
      },
      requestId: params.requestId,
      result: "ok",
    });
  }

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminUserListItem[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name,
    maskedEmail: maskEmailForDisplay(r.email),
    role: r.role,
    status: r.status,
    reputation: r.reputation,
    receivedLikes: r.received_likes,
    mfaEnabled: Boolean(r.mfa_enabled),
    createdAt: r.created_at.toISOString(),
  }));

  return { items, page, pageSize, hasMore, total };
}

/**
 * 读取受限成员详情（GET /api/admin/users/[id]）：
 * 严禁返回密码哈希、会话令牌摘要、MFA 密钥或未脱敏邮箱。
 */
export async function getAdminUserDetail(params: {
  actor: AuthActor;
  userId: string;
}): Promise<AdminUserDetailDto> {
  await assertAuthorized(params.actor, "user:manage");
  const pool = getAppPool();

  const userRes = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    email: string;
    bio: string | null;
    role: UserRole;
    status: UserStatus;
    reputation: number;
    received_likes: number;
    verified_at: Date | null;
    sandbox_until: Date;
    mfa_enabled: boolean;
    created_at: Date;
  }>(
    `SELECT
       u."id"::text,
       u."username",
       u."display_name",
       u."email",
       u."bio",
       u."role",
       u."status",
       u."reputation",
       u."received_likes",
       u."verified_at",
       u."sandbox_until",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled,
       u."created_at"
     FROM "users" u
     WHERE u."id" = $1`,
    [params.userId],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("NOT_FOUND", { message: "用户不存在" });
  }

  const [sessionsRes, growthRes, badgesRes, restrictionsRes] = await Promise.all([
    pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM "user_sessions"
       WHERE "user_id" = $1 AND "revoked_at" IS NULL AND "expires_at" > now()`,
      [params.userId],
    ),
    pool.query<{ xp: string; level: number; actual_total: string }>(
      `SELECT "xp"::text, "level", "actual_total"::text
       FROM "growth_accounts"
       WHERE "user_id" = $1`,
      [params.userId],
    ),
    pool.query<{
      id: string;
      slug: string;
      name: string;
      icon: string;
      color: string;
      system: boolean;
      granted_at: Date;
    }>(
      `SELECT
         b."id"::text,
         b."slug",
         b."name",
         b."icon",
         b."color",
         b."system",
         ub."granted_at"
       FROM "user_badges" ub
       INNER JOIN "badges" b ON b."id" = ub."badge_id"
       WHERE ub."user_id" = $1 AND ub."revoked_at" IS NULL
       ORDER BY b."priority" DESC, ub."granted_at" DESC`,
      [params.userId],
    ),
    pool.query<{
      id: string;
      case_id: string;
      category_id: string | null;
      kind: string;
      starts_at: Date;
      ends_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT
         "id"::text,
         "case_id"::text,
         "category_id"::text,
         "kind",
         "starts_at",
         "ends_at",
         "revoked_at"
       FROM "restrictions"
       WHERE "user_id" = $1
       ORDER BY "created_at" DESC
       LIMIT 20`,
      [params.userId],
    ),
  ]);

  const g = growthRes.rows[0];
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    maskedEmail: maskEmailForDisplay(user.email),
    bio: user.bio,
    role: user.role,
    status: user.status,
    reputation: user.reputation,
    receivedLikes: user.received_likes,
    mfaEnabled: Boolean(user.mfa_enabled),
    verifiedAt: user.verified_at ? user.verified_at.toISOString() : null,
    sandboxUntil: user.sandbox_until.toISOString(),
    createdAt: user.created_at.toISOString(),
    activeSessionsCount: Number(sessionsRes.rows[0]?.cnt ?? "0"),
    growth: {
      xp: Math.max(0, Number(g?.xp ?? "0")),
      level: g?.level ?? 1,
      actualTotal: Number(g?.actual_total ?? "0"),
    },
    badges: badgesRes.rows.map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      icon: b.icon,
      color: b.color,
      system: b.system,
      grantedAt: b.granted_at.toISOString(),
    })),
    restrictions: restrictionsRes.rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      categoryId: r.category_id,
      kind: r.kind,
      startsAt: r.starts_at.toISOString(),
      endsAt: r.ends_at ? r.ends_at.toISOString() : null,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    })),
  };
}

export type AdminUserActionType =
  | "restrict"
  | "unrestrict"
  | "ban"
  | "unban"
  | "revokeSessions"
  | "adjustReputation";

/**
 * 成员处置与设备撤销（POST /api/admin/users/[id]/action）：
 * - ban/unban 强制近期二步，并保护最后一位 owner 不得被封禁
 * - restrict/ban 同事务写入 restrictions 记录（未传 caseId 时自动建立关联治理记录）
 * - revokeSessions/ban 同事务递增 auth_epoch 并撤销全部活跃会话
 */
export async function executeAdminUserAction(params: {
  actor: AuthActor;
  userId: string;
  action: AdminUserActionType;
  reason: string;
  caseId?: string;
  until?: string;
  delta?: number;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  const authAction =
    params.action === "ban" || params.action === "unban" ? "user:ban" : "user:manage";

  let pendingDeniedAudit: Parameters<typeof writeAdminAudit>[1] | null = null;

  try {
    return await withPgTransaction(async (client) => {
      // 锁定目标用户；若涉及封禁 owner 保护，提前检查全部有效 owner
      const targetRes = await client.query<{
        id: string;
        role: UserRole;
        status: UserStatus;
        reputation: number;
        version: string;
      }>(
        `SELECT "id"::text, "role", "status", "reputation", "version"::text
         FROM "users"
         WHERE "id" = $1
         FOR UPDATE`,
        [params.userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
      }

      let ownerCount: number | undefined;
      if (params.action === "ban" && target.role === "owner") {
        const lockedOwners = await client.query<{ id: string }>(
          `SELECT "id"::text
           FROM "users"
           WHERE "role" = 'owner'
             AND "status" NOT IN ('banned', 'closing', 'erased')
           ORDER BY "id" ASC
           FOR UPDATE`,
        );
        ownerCount = lockedOwners.rows.length;
      }

      try {
        await assertAuthorized(
          params.actor,
          authAction,
          {
            targetUserId: target.id,
            targetRole: target.role,
            ownerCount,
          },
          { client },
        );
      } catch (err) {
        // 先记录待写审计，待事务回滚释放 users 行锁后再落库，避免与 FK KEY SHARE 锁死锁
        pendingDeniedAudit = {
          actorId: params.actor.id,
          action: `user.action.${params.action}`,
          target: `user:${target.id}`,
          reason: params.reason,
          maskedDiff: { code: err instanceof AppError ? err.code : "DENIED" },
          requestId: params.requestId,
          result: "denied",
        };
        throw err;
      }

    const now = new Date();
    const endsAt = params.until ? new Date(params.until) : null;
    if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= now.getTime())) {
      throw new AppError("VALIDATION_ERROR", { message: "限制截止时间必须晚于当前时间" });
    }

    const ensureCaseId = async (): Promise<string> => {
      if (params.caseId) {
        const cRes = await client.query<{ id: string }>(
          `SELECT "id"::text FROM "cases" WHERE "id" = $1`,
          [params.caseId],
        );
        if (!cRes.rows[0]) {
          throw new AppError("NOT_FOUND", { message: "关联案件不存在" });
        }
        return cRes.rows[0].id;
      }
      const created = await client.query<{ id: string }>(
        `INSERT INTO "cases" ("kind", "resource_id", "assignee_id", "status", "priority", "decision", "reason", "decided_at")
         VALUES ('user_action', $1, $2, 'resolved', 0, $3, $4, $5)
         RETURNING "id"::text`,
        [target.id, params.actor.id, params.action, params.reason, now],
      );
      return created.rows[0]!.id;
    };

    let nextStatus: UserStatus = target.status;
    let maskedDiff: Record<string, unknown> = { action: params.action };

    if (params.action === "restrict") {
      const caseId = await ensureCaseId();
      await client.query(
        `UPDATE "users" SET "status" = 'restricted', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [target.id, now],
      );
      await client.query(
        `INSERT INTO "restrictions" ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at")
         VALUES ($1, $2, NULL, 'restricted', $3, $4)`,
        [target.id, caseId, now, endsAt],
      );
      nextStatus = "restricted";
      maskedDiff = { beforeStatus: target.status, afterStatus: "restricted", caseId, endsAt: endsAt?.toISOString() ?? null };
    } else if (params.action === "unrestrict") {
      await client.query(
        `UPDATE "users" SET "status" = 'active', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [target.id, now],
      );
      await client.query(
        `UPDATE "restrictions" SET "revoked_at" = $2, "updated_at" = $2
         WHERE "user_id" = $1 AND "kind" = 'restricted' AND "revoked_at" IS NULL`,
        [target.id, now],
      );
      nextStatus = "active";
      maskedDiff = { beforeStatus: target.status, afterStatus: "active" };
    } else if (params.action === "ban") {
      const caseId = await ensureCaseId();
      await client.query(
        `UPDATE "users" SET "status" = 'banned', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [target.id, now],
      );
      await client.query(
        `INSERT INTO "restrictions" ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at")
         VALUES ($1, $2, NULL, 'banned', $3, $4)`,
        [target.id, caseId, now, endsAt],
      );
      const revoked = await revokeAllSessions(target.id, { now, client });
      nextStatus = "banned";
      maskedDiff = {
        beforeStatus: target.status,
        afterStatus: "banned",
        caseId,
        revokedSessions: revoked.revokedCount,
        authEpoch: revoked.authEpoch,
      };
    } else if (params.action === "unban") {
      await client.query(
        `UPDATE "users" SET "status" = 'active', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [target.id, now],
      );
      await client.query(
        `UPDATE "restrictions" SET "revoked_at" = $2, "updated_at" = $2
         WHERE "user_id" = $1 AND "kind" = 'banned' AND "revoked_at" IS NULL`,
        [target.id, now],
      );
      nextStatus = "active";
      maskedDiff = { beforeStatus: target.status, afterStatus: "active" };
    } else if (params.action === "revokeSessions") {
      const revoked = await revokeAllSessions(target.id, { now, client });
      await client.query(
        `UPDATE "users" SET "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [target.id, now],
      );
      maskedDiff = { revokedSessions: revoked.revokedCount, authEpoch: revoked.authEpoch };
    } else if (params.action === "adjustReputation") {
      const delta = params.delta;
      if (delta === undefined || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 500) {
        throw new AppError("VALIDATION_ERROR", {
          message: "信誉调整 delta 必须为 [-500, 500] 内的非零整数",
        });
      }
      const nextRep = target.reputation + delta;
      await client.query(
        `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason")
         VALUES ($1, $2, $3, $4)`,
        [target.id, `admin:adj:${params.requestId}:${crypto.randomUUID().slice(0, 8)}`, delta, params.reason],
      );
      await client.query(
        `UPDATE "users" SET "reputation" = $2, "version" = "version" + 1, "updated_at" = $3 WHERE "id" = $1`,
        [target.id, nextRep, now],
      );
      maskedDiff = { beforeReputation: target.reputation, delta, afterReputation: nextRep };
    }

    const verRes = await client.query<{ version: string }>(
      `SELECT "version"::text FROM "users" WHERE "id" = $1`,
      [target.id],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: `user.action.${params.action}`,
      target: `user:${target.id}`,
      reason: params.reason,
      maskedDiff,
      requestId: params.requestId,
      result: "ok",
    });

    return {
      id: target.id,
      version: Number(verRes.rows[0]?.version ?? target.version),
      status: nextStatus,
    };
  });
  } catch (err) {
    if (pendingDeniedAudit) {
      await writeAdminAudit(getAppPool(), pendingDeniedAudit);
    }
    throw err;
  }
}

/**
 * 变更用户全局角色（PUT /api/admin/users/[id]/role）：
 * - 仅 owner + 近期二步
 * - scopeIds 必须为空数组（版主任命只走 /admin/moderators）
 * - 事务内锁定全部有效 owner 行，保护最后一位 owner 不得降级
 * - 角色变更同事务 auth_epoch + 1 并撤销该用户全部会话
 */
export async function updateAdminUserRole(params: {
  actor: AuthActor;
  userId: string;
  role: "user" | "admin" | "owner";
  scopeIds: string[];
  reason: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  if (params.scopeIds.length > 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "全局角色接口不允许传 scopeIds，版主任命请使用 /admin/moderators",
    });
  }

  let pendingDeniedAudit: Parameters<typeof writeAdminAudit>[1] | null = null;

  try {
    return await withPgTransaction(async (client) => {
      // 统一锁序：先锁全部有效 owner 防并发降级最后一位 owner，再锁目标用户
      const lockedOwners = await client.query<{ id: string }>(
        `SELECT "id"::text
         FROM "users"
         WHERE "role" = 'owner'
           AND "status" NOT IN ('banned', 'closing', 'erased')
         ORDER BY "id" ASC
         FOR UPDATE`,
      );

      const targetRes = await client.query<{
        id: string;
        role: UserRole;
        status: UserStatus;
        version: string;
      }>(
        `SELECT "id"::text, "role", "status", "version"::text
         FROM "users"
         WHERE "id" = $1
         FOR UPDATE`,
        [params.userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
      }

      try {
        await assertAuthorized(
          params.actor,
          "user:role_change",
          {
            targetUserId: target.id,
            targetRole: target.role,
            nextRole: params.role,
            ownerCount: lockedOwners.rows.length,
          },
          { client },
        );
      } catch (err) {
        pendingDeniedAudit = {
          actorId: params.actor.id,
          action: "user.role.change",
          target: `user:${target.id}`,
          reason: params.reason,
          maskedDiff: {
            fromRole: target.role,
            toRole: params.role,
            code: err instanceof AppError ? err.code : "DENIED",
          },
          requestId: params.requestId,
          result: "denied",
        };
        throw err;
      }

    const now = new Date();
    const updRes = await client.query<{ version: string }>(
      `UPDATE "users"
       SET "role" = $2, "version" = "version" + 1, "updated_at" = $3
       WHERE "id" = $1
       RETURNING "version"::text`,
      [target.id, params.role, now],
    );

    const revoked = await revokeAllSessions(target.id, { now, client });

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "user.role.change",
      target: `user:${target.id}`,
      reason: params.reason,
      maskedDiff: {
        fromRole: target.role,
        toRole: params.role,
        revokedSessions: revoked.revokedCount,
        authEpoch: revoked.authEpoch,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      id: target.id,
      version: Number(updRes.rows[0]?.version ?? target.version),
      status: params.role,
    };
  });
  } catch (err) {
    if (pendingDeniedAudit) {
      await writeAdminAudit(getAppPool(), pendingDeniedAudit);
    }
    throw err;
  }
}

/**
 * 手授或回收用户徽章（PUT /api/admin/users/[id]/badges）：
 * - 严禁手授/回收系统角色徽章（system=true，如 admin / moderator），拒绝并写入审计
 * - 普通徽章复用 badge_sources 多来源保护机制
 */
export async function updateAdminUserBadge(params: {
  actor: AuthActor;
  userId: string;
  badgeId: string;
  enabled: boolean;
  reason: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "user:manage");

  let pendingDeniedAudit: Parameters<typeof writeAdminAudit>[1] | null = null;

  try {
    return await withPgTransaction(async (client) => {
      const userRes = await client.query<{ id: string; version: string }>(
        `SELECT "id"::text, "version"::text FROM "users" WHERE "id" = $1 FOR UPDATE`,
        [params.userId],
      );
      const badgeRes = await client.query<{ id: string; slug: string; name: string; system: boolean }>(
        `SELECT "id"::text, "slug", "name", "system" FROM "badges" WHERE "id" = $1`,
        [params.badgeId],
      );

      const user = userRes.rows[0];
      if (!user) {
        throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
      }
      const badge = badgeRes.rows[0];
      if (!badge) {
        throw new AppError("NOT_FOUND", { message: "徽章不存在" });
      }

      // 禁止手授/回收系统角色徽章（Q037），先暂存审计待回滚释放锁后再落库
      if (badge.system || badge.slug === "admin" || badge.slug === "moderator") {
        pendingDeniedAudit = {
          actorId: params.actor.id,
          action: params.enabled ? "user.badge.grant" : "user.badge.revoke",
          target: `user:${user.id}:badge:${badge.slug}`,
          reason: params.reason,
          maskedDiff: { badgeId: badge.id, badgeSlug: badge.slug, system: true, code: "FORBIDDEN" },
          requestId: params.requestId,
          result: "denied",
        };
        throw new AppError("FORBIDDEN", {
          message: "禁止手工授予或回收系统角色徽章（admin/moderator 等）",
        });
      }

    const now = new Date();
    const sourceKey = `admin:manual:${badge.id}`;
    let status = "revoked";

    if (params.enabled) {
      await grantBadgeSource(client, {
        userId: user.id,
        badgeId: badge.id,
        sourceKey,
        reason: params.reason,
        now,
      });
      status = "granted";
    } else {
      const revoked = await revokeBadgeSource(client, {
        userId: user.id,
        badgeId: badge.id,
        sourceKey,
        now,
      });
      // 若此前存在无 badge_sources 的历史手工行，同样安全撤回
      if (!revoked.sourceRevoked && revoked.remainingSources === 0) {
        await client.query(
          `UPDATE "user_badges" SET "revoked_at" = $3, "updated_at" = $3
           WHERE "user_id" = $1 AND "badge_id" = $2 AND "revoked_at" IS NULL`,
          [user.id, badge.id, now],
        );
      }
      status = revoked.remainingSources > 0 ? "source_revoked_retained" : "revoked";
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: params.enabled ? "user.badge.grant" : "user.badge.revoke",
      target: `user:${user.id}:badge:${badge.slug}`,
      reason: params.reason,
      maskedDiff: { badgeId: badge.id, badgeSlug: badge.slug, enabled: params.enabled, status },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      id: user.id,
      version: Number(user.version),
      status,
    };
  });
  } catch (err) {
    if (pendingDeniedAudit) {
      await writeAdminAudit(getAppPool(), pendingDeniedAudit);
    }
    throw err;
  }
}
