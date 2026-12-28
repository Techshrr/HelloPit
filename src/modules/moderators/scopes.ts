import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import {
  MOD_ALL_PERMISSIONS,
  assertAuthorized,
  authorize,
  type AuthActor,
  type ModeratorPermission,
  type ModeratorScopeState,
} from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { enqueueNotification } from "@/modules/notifications/service";

export const DEFAULT_TERM_DAYS = 90;
export const DEFAULT_INVITATION_DAYS = 7;
export const MAX_CATEGORY_PINS = 3;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ACTIVE_GIVEAWAY_STATES = ["submitted", "scheduled", "open", "paused", "frozen"] as const;

function parsePermissions(raw: unknown): ModeratorPermission[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(MOD_ALL_PERMISSIONS);
  return [...new Set(raw.filter((p): p is ModeratorPermission => typeof p === "string" && allowed.has(p)))];
}

async function releaseUserClaimedCasesInCategory(
  client: PoolClient,
  userId: string,
  categoryId: string,
  now: Date,
): Promise<number> {
  const res = await client.query(
    `UPDATE "cases"
     SET "status" = 'open',
         "assignee_id" = NULL,
         "lease_until" = NULL,
         "version" = "version" + 1,
         "updated_at" = $3
     WHERE "assignee_id" = $1
       AND "category_id" = $2
       AND "status" = 'claimed'`,
    [userId, categoryId, now],
  );
  return res.rowCount ?? 0;
}

async function syncUserModeratorRoleCache(
  client: PoolClient,
  userId: string,
  now: Date,
): Promise<void> {
  const userRes = await client.query<{ role: string }>(
    `SELECT "role" FROM "users" WHERE "id" = $1 FOR UPDATE`,
    [userId],
  );
  const currentRole = userRes.rows[0]?.role;
  // 管理员与所有者沿用其全局角色，不降级为版主（docs/21）
  if (!currentRole || currentRole === "admin" || currentRole === "owner") {
    return;
  }
  const activeRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "moderator_scopes"
     WHERE "user_id" = $1
       AND "state" = 'active'
       AND "starts_at" <= $2
       AND "ends_at" > $2`,
    [userId, now],
  );
  const hasActive = Number(activeRes.rows[0]?.cnt ?? 0) > 0;
  const nextRole = hasActive ? "moderator" : "user";
  if (nextRole !== currentRole) {
    await client.query(
      `UPDATE "users" SET "role" = $2, "updated_at" = $3 WHERE "id" = $1`,
      [userId, nextRole, now],
    );
  }
}

/**
 * 仅 owner（且近期二步）邀请已有且邮箱已验证的正常成员担任版主（docs/21，R022）：
 * - 默认任期 90 天，接受期 7 天
 * - 接受前与未开二步前无管理权
 * - 管理员/所有者不可降级为版主
 */
export async function inviteModerator(params: {
  actor: AuthActor;
  userId: string;
  categoryIds: string[];
  permissions: ModeratorPermission[];
  startsAt: string;
  endsAt: string;
  publicNote?: string;
  reason: string;
  requestId: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "任命原因须为 5–500 个字符" });
  }
  const categoryIds = [...new Set(params.categoryIds)];
  const permissions = parsePermissions(params.permissions);
  if (categoryIds.length === 0 || permissions.length === 0) {
    throw new AppError("VALIDATION_ERROR", { message: "必须至少选择一个分类和一项权限" });
  }

  const startsAt = new Date(params.startsAt);
  const endsAt = new Date(params.endsAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
    throw new AppError("VALIDATION_ERROR", { message: "任期结束时间必须晚于开始时间" });
  }
  const modCfg = await getEffectiveRuntimeSection("moderators");
  const invitationDays = modCfg.invitationDays ?? DEFAULT_INVITATION_DAYS;
  const acceptUntil = new Date(now.getTime() + invitationDays * MS_PER_DAY);

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 仅所有者且近期二步
    await assertAuthorized(params.actor, "moderator:manage", {}, { now, client });

    // 禁止自荐自动授权
    if (params.actor.id === params.userId) {
      throw new AppError("FORBIDDEN", { message: "不能向本人发起版主任命邀请" });
    }

    // 目标用户校验：已存在、邮箱已验证、正常状态、非 admin/owner
    const uRes = await client.query<{
      id: string;
      role: string;
      status: string;
      verified_at: Date | null;
      display_name: string;
    }>(
      `SELECT "id"::text, "role", "status", "verified_at", "display_name"
       FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [params.userId],
    );
    const targetUser = uRes.rows[0];
    if (!targetUser) {
      throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
    }
    if (targetUser.status !== "active") {
      throw new AppError("VALIDATION_ERROR", { message: "仅正常状态的成员可被邀请担任版主" });
    }
    if (!targetUser.verified_at) {
      throw new AppError("VALIDATION_ERROR", { message: "目标用户尚未完成邮箱验证" });
    }
    if (targetUser.role === "admin" || targetUser.role === "owner") {
      throw new AppError("VALIDATION_ERROR", { message: "管理员与所有者沿用全局角色，不降级为版主" });
    }

    // 校验所有分类存在
    const catRes = await client.query<{ id: string; name: string }>(
      `SELECT "id"::text, "name" FROM "categories" WHERE "id" = ANY($1::bigint[]) AND "status" = 'active'`,
      [categoryIds],
    );
    if (catRes.rows.length !== categoryIds.length) {
      throw new AppError("VALIDATION_ERROR", { message: "包含不存在或已停用的分类" });
    }

    const createdScopes: Array<{ id: string; categoryId: string; state: "invited"; acceptUntil: string }> = [];

    for (const categoryId of categoryIds) {
      const existingRes = await client.query<{
        id: string;
        state: ModeratorScopeState;
        permissions: unknown;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT "id"::text, "state", "permissions", "starts_at", "ends_at"
         FROM "moderator_scopes"
         WHERE "user_id" = $1 AND "category_id" = $2
         FOR UPDATE`,
        [params.userId, categoryId],
      );
      const prev = existingRes.rows[0];

      let scopeId: string;
      const priorSnapshot = prev
        ? {
            state: prev.state,
            permissions: parsePermissions(prev.permissions),
            startsAt: prev.starts_at.toISOString(),
            endsAt: prev.ends_at.toISOString(),
          }
        : {};

      if (prev) {
        const upd = await client.query<{ id: string }>(
          `UPDATE "moderator_scopes"
           SET "state" = 'invited',
               "permissions" = $2::jsonb,
               "starts_at" = $3,
               "ends_at" = $4,
               "accept_until" = $5,
               "assigned_by" = $6,
               "accepted_at" = NULL,
               "public_note" = $7,
               "reason" = $8,
               "version" = "version" + 1,
               "updated_at" = $9
           WHERE "id" = $1
           RETURNING "id"::text`,
          [
            prev.id,
            JSON.stringify(permissions),
            startsAt,
            endsAt,
            acceptUntil,
            params.actor.id!,
            params.publicNote?.trim() || null,
            reason,
            now,
          ],
        );
        scopeId = upd.rows[0]!.id;
      } else {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO "moderator_scopes"
             ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at",
              "accept_until", "assigned_by", "public_note", "reason", "created_at", "updated_at")
           VALUES ($1, $2, 'invited', $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $10)
           RETURNING "id"::text`,
          [
            params.userId,
            categoryId,
            JSON.stringify(permissions),
            startsAt,
            endsAt,
            acceptUntil,
            params.actor.id!,
            params.publicNote?.trim() || null,
            reason,
            now,
          ],
        );
        scopeId = ins.rows[0]!.id;
      }

      const currentSnapshot = {
        state: "invited",
        permissions,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        acceptUntil: acceptUntil.toISOString(),
      };

      await client.query(
        `INSERT INTO "moderator_history"
           ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
         VALUES ($1, 'invite', $2, $3::jsonb, $4::jsonb, $5, $6, $6)`,
        [
          scopeId,
          params.actor.id!,
          JSON.stringify(priorSnapshot),
          JSON.stringify(currentSnapshot),
          reason,
          now,
        ],
      );

      createdScopes.push({
        id: scopeId,
        categoryId,
        state: "invited",
        acceptUntil: acceptUntil.toISOString(),
      });
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'moderator.invite', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id!,
        `user:${params.userId}`,
        reason,
        JSON.stringify({ categoryIds, permissions, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() }),
        params.requestId,
      ],
    );

    await enqueueNotification(
      {
        recipientId: params.userId,
        eventKey: `mod:invite:${params.userId}:${now.getTime()}`,
        kind: "system",
        target: {
          title: "你收到了一份版主任命邀请",
          excerpt: `请在 ${invitationDays} 日内前往设置中心完成二步验证后接受或拒绝。`,
          link: "/settings/moderation",
        },
      },
      client,
    );

    await enqueueDomainMailJob({
      client,
      userId: params.userId,
      template: "moderator_invite",
      eventKey: `mail:moderator_invite:${params.userId}:${createdScopes[0]?.id ?? now.getTime()}`,
    });

    await client.query("COMMIT");
    return { scopes: createdScopes, acceptUntil: acceptUntil.toISOString() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 候选人查看本人收到的任命邀请与当前辖区（/settings/moderation）。
 */
export async function listMyModerationAppointments(
  userId: string,
  now: Date = new Date(),
  client?: DbQueryable,
) {
  const db = client ?? getAppPool();

  const [mfaRes, scopeRes, renewRes] = await Promise.all([
    db.query<{ enabled: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM "mfa_factors" WHERE "user_id" = $1 AND "enabled_at" IS NOT NULL) AS enabled`,
      [userId],
    ),
    db.query<{
      id: string;
      category_id: string;
      category_slug: string;
      category_name: string;
      state: ModeratorScopeState;
      permissions: unknown;
      starts_at: Date;
      ends_at: Date;
      accept_until: Date;
      accepted_at: Date | null;
      public_note: string | null;
      reason: string;
      version: string;
    }>(
      `SELECT
         ms."id"::text,
         ms."category_id"::text,
         c."slug" AS category_slug,
         c."name" AS category_name,
         ms."state",
         ms."permissions",
         ms."starts_at",
         ms."ends_at",
         ms."accept_until",
         ms."accepted_at",
         ms."public_note",
         ms."reason",
         ms."version"::text
       FROM "moderator_scopes" ms
       INNER JOIN "categories" c ON c."id" = ms."category_id"
       WHERE ms."user_id" = $1
       ORDER BY ms."updated_at" DESC, ms."id" DESC`,
      [userId],
    ),
    db.query<{
      id: string;
      sealed_payload: string | null;
      expires_at: Date;
    }>(
      `SELECT "id"::text, "sealed_payload", "expires_at"
       FROM "auth_challenges"
       WHERE "kind" = 'scope_change'
         AND "user_id" = $1
         AND "consumed_at" IS NULL
         AND "expires_at" > $2
       ORDER BY "created_at" DESC`,
      [userId, now],
    ),
  ]);

  const pendingRenewals = new Map<string, { challengeId: string; endsAt: string; expiresAt: string }>();
  for (const r of renewRes.rows) {
    if (!r.sealed_payload) continue;
    try {
      const parsed = JSON.parse(r.sealed_payload) as { scopeId?: string; endsAt?: string };
      if (parsed.scopeId && parsed.endsAt && !pendingRenewals.has(parsed.scopeId)) {
        pendingRenewals.set(parsed.scopeId, {
          challengeId: r.id,
          endsAt: parsed.endsAt,
          expiresAt: r.expires_at.toISOString(),
        });
      }
    } catch {
      // ignore malformed
    }
  }

  return {
    mfaEnabled: Boolean(mfaRes.rows[0]?.enabled),
    items: scopeRes.rows.map((r) => {
      const effectiveState: ModeratorScopeState =
        r.state === "active" && r.ends_at.getTime() <= now.getTime()
          ? "expired"
          : r.state === "invited" && r.accept_until.getTime() <= now.getTime()
            ? "expired"
            : r.state;
      return {
        id: r.id,
        categoryId: r.category_id,
        categorySlug: r.category_slug,
        categoryName: r.category_name,
        state: effectiveState,
        permissions: parsePermissions(r.permissions),
        startsAt: r.starts_at.toISOString(),
        endsAt: r.ends_at.toISOString(),
        acceptUntil: r.accept_until.toISOString(),
        acceptedAt: r.accepted_at ? r.accepted_at.toISOString() : null,
        publicNote: r.public_note,
        pendingRenewal: pendingRenewals.get(r.id) ?? null,
        version: Number(r.version),
      };
    }),
  };
}

/**
 * 候选人接受或拒绝版主邀请 / 续期邀请（R022）：
 * - 允许使用普通成员会话接受
 * - 接受前必须已启用 MFA（403 MFA_REQUIRED）
 * - 接受期 7 日内有效，过期拒绝（410 TOKEN_EXPIRED）
 * - 接受后递增 auth_epoch、同步 users.role='moderator' 展示缓存并写历史
 */
export async function respondModeratorAppointment(params: {
  actor: AuthActor;
  scopeId: string;
  accept: boolean;
  requestId: string;
  now?: Date;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const sRes = await client.query<{
      id: string;
      user_id: string;
      category_id: string;
      state: ModeratorScopeState;
      permissions: unknown;
      starts_at: Date;
      ends_at: Date;
      accept_until: Date;
    }>(
      `SELECT "id"::text, "user_id"::text, "category_id"::text, "state",
              "permissions", "starts_at", "ends_at", "accept_until"
       FROM "moderator_scopes"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.scopeId],
    );
    const scope = sRes.rows[0];
    if (!scope || scope.user_id !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的版主任命记录" });
    }

    // 优先检查是否存在待确认续期请求（auth_challenges kind='scope_change'）
    if (scope.state === "active") {
      const chRes = await client.query<{
        id: string;
        sealed_payload: string | null;
        expires_at: Date;
      }>(
        `SELECT "id"::text, "sealed_payload", "expires_at"
         FROM "auth_challenges"
         WHERE "kind" = 'scope_change'
           AND "user_id" = $1
           AND "consumed_at" IS NULL
           AND "expires_at" > $2
           AND "sealed_payload" IS NOT NULL
         ORDER BY "created_at" DESC`,
        [params.actor.id, now],
      );
      const match = chRes.rows.find((row) => {
        try {
          const p = JSON.parse(row.sealed_payload!) as { scopeId?: string };
          return p.scopeId === scope.id;
        } catch {
          return false;
        }
      });

      if (!match) {
        throw new AppError("VERSION_CONFLICT", { message: "当前任命已生效，无待确认的续期或变更" });
      }

      if (params.accept) {
        const mfaRes = await client.query<{ enabled: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM "mfa_factors" WHERE "user_id" = $1 AND "enabled_at" IS NOT NULL) AS enabled`,
          [params.actor.id],
        );
        if (!mfaRes.rows[0]?.enabled) {
          throw new AppError("MFA_REQUIRED", { message: "接受版主续期必须先启用二步验证" });
        }
        const payload = JSON.parse(match.sealed_payload!) as { endsAt: string };
        const nextEndsAt = new Date(payload.endsAt);
        await client.query(
          `UPDATE "moderator_scopes"
           SET "ends_at" = $2, "version" = "version" + 1, "updated_at" = $3
           WHERE "id" = $1`,
          [scope.id, nextEndsAt, now],
        );
        await client.query(
          `INSERT INTO "moderator_history"
             ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
           VALUES ($1, 'renew_accepted', $2, $3::jsonb, $4::jsonb, '候选人确认续期', $5, $5)`,
          [
            scope.id,
            params.actor.id,
            JSON.stringify({ endsAt: scope.ends_at.toISOString() }),
            JSON.stringify({ endsAt: nextEndsAt.toISOString() }),
            now,
          ],
        );
      }

      await client.query(
        `UPDATE "auth_challenges" SET "consumed_at" = $2, "updated_at" = $2 WHERE "id" = $1`,
        [match.id, now],
      );

      await client.query("COMMIT");
      return {
        id: scope.id,
        state: "active" as ModeratorScopeState,
        accepted: params.accept,
      };
    }

    if (scope.state !== "invited") {
      throw new AppError("VERSION_CONFLICT", {
        message: "该任命邀请已处理或已失效",
        details: { currentState: scope.state },
      });
    }

    if (scope.accept_until.getTime() <= now.getTime()) {
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'expired', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.id, now],
      );
      await client.query("COMMIT");
      throw new AppError("TOKEN_EXPIRED", { message: "版主邀请已超过 7 日接受期" });
    }

    const prior = { state: scope.state, permissions: parsePermissions(scope.permissions) };

    if (!params.accept) {
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'declined', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.id, now],
      );
      await client.query(
        `INSERT INTO "moderator_history"
           ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
         VALUES ($1, 'decline', $2, $3::jsonb, $4::jsonb, '候选人拒绝版主邀请', $5, $5)`,
        [scope.id, params.actor.id, JSON.stringify(prior), JSON.stringify({ state: "declined" }), now],
      );
      await client.query("COMMIT");
      return { id: scope.id, state: "declined" as ModeratorScopeState, accepted: false };
    }

    // 接受前强制核验已启用二步验证（R022）
    const mfaRes = await client.query<{ enabled: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM "mfa_factors" WHERE "user_id" = $1 AND "enabled_at" IS NOT NULL) AS enabled`,
      [params.actor.id],
    );
    if (!mfaRes.rows[0]?.enabled) {
      throw new AppError("MFA_REQUIRED", {
        message: "接受版主任命前必须先完成二步验证（TOTP）绑定",
      });
    }

    await client.query(
      `UPDATE "moderator_scopes"
       SET "state" = 'active',
           "accepted_at" = $2,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [scope.id, now],
    );

    // 递增 auth_epoch（提示重新登录）并同步角色展示缓存
    await client.query(
      `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
      [params.actor.id, now],
    );
    await syncUserModeratorRoleCache(client, params.actor.id, now);

    await client.query(
      `INSERT INTO "moderator_history"
         ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
       VALUES ($1, 'accept', $2, $3::jsonb, $4::jsonb, '候选人完成二步验证并接受任命', $5, $5)`,
      [
        scope.id,
        params.actor.id,
        JSON.stringify(prior),
        JSON.stringify({ state: "active", permissions: parsePermissions(scope.permissions), acceptedAt: now.toISOString() }),
        now,
      ],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'moderator.accept', $2, '候选人接受版主邀请', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `moderator_scope:${scope.id}`,
        JSON.stringify({ categoryId: scope.category_id, state: "active" }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return { id: scope.id, state: "active" as ModeratorScopeState, accepted: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 所有者变更版主任期与权限（reduce / renew / suspend / resume / revoke）：
 * - 扩权必须走新邀请（reduce 禁止增加新权限）
 * - 缩权/暂停/撤销立即生效并递增 auth_epoch + 写 moderator_history + 释放案件租约
 * - 续期写入 auth_challenges(kind='scope_change')，不提前延长 ends_at
 * - 仅撤一区时另一区保留（R024）
 */
export async function updateModeratorScope(params: {
  actor: AuthActor;
  scopeId: string;
  action: "reduce" | "renew" | "suspend" | "resume" | "revoke";
  permissions?: ModeratorPermission[];
  endsAt?: string;
  reason: string;
  requestId: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "操作原因须为 5–500 个字符" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await assertAuthorized(params.actor, "moderator:manage", {}, { now, client });

    const sRes = await client.query<{
      id: string;
      user_id: string;
      category_id: string;
      state: ModeratorScopeState;
      permissions: unknown;
      starts_at: Date;
      ends_at: Date;
    }>(
      `SELECT "id"::text, "user_id"::text, "category_id"::text, "state", "permissions", "starts_at", "ends_at"
       FROM "moderator_scopes"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.scopeId],
    );
    const scope = sRes.rows[0];
    if (!scope) {
      throw new AppError("NOT_FOUND", { message: "版主任命记录不存在" });
    }

    const oldPerms = parsePermissions(scope.permissions);
    const prior = {
      state: scope.state,
      permissions: oldPerms,
      startsAt: scope.starts_at.toISOString(),
      endsAt: scope.ends_at.toISOString(),
    };
    let current: Record<string, unknown> = { ...prior };
    let releasedCases = 0;

    if (params.action === "reduce") {
      if (!params.permissions || params.permissions.length === 0) {
        throw new AppError("VALIDATION_ERROR", { message: "缩权必须提供保留的权限列表" });
      }
      const nextPerms = parsePermissions(params.permissions);
      const oldSet = new Set(oldPerms);
      for (const p of nextPerms) {
        if (!oldSet.has(p)) {
          throw new AppError("FORBIDDEN", {
            message: "缩权操作禁止新增权限；扩权须通过 POST /api/admin/moderators 重新发起邀请",
          });
        }
      }
      await client.query(
        `UPDATE "moderator_scopes" SET "permissions" = $2::jsonb, "version" = "version" + 1, "updated_at" = $3 WHERE "id" = $1`,
        [scope.id, JSON.stringify(nextPerms), now],
      );
      await client.query(
        `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.user_id, now],
      );
      current = { ...prior, permissions: nextPerms };
    } else if (params.action === "renew") {
      if (!params.endsAt) {
        throw new AppError("VALIDATION_ERROR", { message: "续期必须指定新的 endsAt 时间" });
      }
      const nextEndsAt = new Date(params.endsAt);
      if (Number.isNaN(nextEndsAt.getTime()) || nextEndsAt.getTime() <= scope.ends_at.getTime()) {
        throw new AppError("VALIDATION_ERROR", { message: "续期结束时间必须晚于当前任期结束时间" });
      }
      // 续期放独立 auth_challenges(kind='scope_change')，不提前延长当前授权（docs/23）
      const modCfg = await getEffectiveRuntimeSection("moderators");
      const invitationDays = modCfg.invitationDays ?? DEFAULT_INVITATION_DAYS;
      const digest = crypto.randomBytes(32).toString("hex");
      const challengeExpires = new Date(now.getTime() + invitationDays * MS_PER_DAY);
      await client.query(
        `INSERT INTO "auth_challenges"
           ("digest", "kind", "user_id", "sealed_payload", "expires_at", "created_at", "updated_at")
         VALUES ($1, 'scope_change', $2, $3, $4, $5, $5)`,
        [
          digest,
          scope.user_id,
          JSON.stringify({ scopeId: scope.id, endsAt: nextEndsAt.toISOString(), action: "renew" }),
          challengeExpires,
          now,
        ],
      );
      current = { ...prior, pendingRenewEndsAt: nextEndsAt.toISOString() };
    } else if (params.action === "suspend") {
      if (scope.state !== "active") {
        throw new AppError("VERSION_CONFLICT", { message: "仅生效中的任命可暂停" });
      }
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'suspended', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.id, now],
      );
      await client.query(
        `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.user_id, now],
      );
      releasedCases = await releaseUserClaimedCasesInCategory(client, scope.user_id, scope.category_id, now);
      await syncUserModeratorRoleCache(client, scope.user_id, now);
      current = { ...prior, state: "suspended", releasedCases };
    } else if (params.action === "resume") {
      if (scope.state !== "suspended") {
        throw new AppError("VERSION_CONFLICT", { message: "仅已暂停的任命可恢复" });
      }
      if (scope.ends_at.getTime() <= now.getTime()) {
        throw new AppError("SCOPE_EXPIRED", { message: "任期已到期，无法恢复，请重新发起邀请" });
      }
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'active', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.id, now],
      );
      await client.query(
        `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.user_id, now],
      );
      await syncUserModeratorRoleCache(client, scope.user_id, now);
      current = { ...prior, state: "active" };
    } else if (params.action === "revoke") {
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'revoked', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.id, now],
      );
      await client.query(
        `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [scope.user_id, now],
      );
      releasedCases = await releaseUserClaimedCasesInCategory(client, scope.user_id, scope.category_id, now);
      // 仅撤一区时另一区保留（R024）
      await syncUserModeratorRoleCache(client, scope.user_id, now);
      current = { ...prior, state: "revoked", releasedCases };
    }

    await client.query(
      `INSERT INTO "moderator_history"
         ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $7)`,
      [
        scope.id,
        params.action,
        params.actor.id!,
        JSON.stringify(prior),
        JSON.stringify(current),
        reason,
        now,
      ],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id!,
        `moderator.${params.action}`,
        `moderator_scope:${scope.id}`,
        reason,
        JSON.stringify({ prior, current }),
        params.requestId,
      ],
    );

    await enqueueNotification(
      {
        recipientId: scope.user_id,
        eventKey: `mod:scope_changed:${scope.id}:${params.action}:${now.getTime()}`,
        kind: "system",
        target: {
          title: `版主辖区变更：${params.action}`,
          excerpt: reason.slice(0, 160),
          link: "/settings/moderation",
        },
      },
      client,
    );

    await enqueueDomainMailJob({
      client,
      userId: scope.user_id,
      template: "moderator_scope_changed",
      eventKey: `mail:moderator_scope_changed:${scope.id}:${params.action}:${now.getTime()}`,
    });

    await client.query("COMMIT");
    return {
      id: scope.id,
      action: params.action,
      state: (current.state as ModeratorScopeState) ?? scope.state,
      releasedCases,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 清理到期版主任期：置 expired、递增 auth_epoch、释放领取租约、写 moderator_history（R023）。
 */
export async function expireOverdueScopes(now: Date = new Date()): Promise<{ expiredCount: number; releasedCases: number }> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const overdueRes = await client.query<{
      id: string;
      user_id: string;
      category_id: string;
      permissions: unknown;
      ends_at: Date;
    }>(
      `SELECT "id"::text, "user_id"::text, "category_id"::text, "permissions", "ends_at"
       FROM "moderator_scopes"
       WHERE "state" = 'active' AND "ends_at" <= $1
       FOR UPDATE`,
      [now],
    );

    let releasedCases = 0;
    for (const row of overdueRes.rows) {
      await client.query(
        `UPDATE "moderator_scopes" SET "state" = 'expired', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [row.id, now],
      );
      await client.query(
        `UPDATE "users" SET "auth_epoch" = "auth_epoch" + 1, "updated_at" = $2 WHERE "id" = $1`,
        [row.user_id, now],
      );
      releasedCases += await releaseUserClaimedCasesInCategory(client, row.user_id, row.category_id, now);
      await syncUserModeratorRoleCache(client, row.user_id, now);

      await client.query(
        `INSERT INTO "moderator_history"
           ("scope_id", "action", "actor_id", "prior", "current", "reason", "created_at", "updated_at")
         VALUES ($1, 'expire', $2, $3::jsonb, $4::jsonb, '任期到期自动失效', $5, $5)`,
        [
          row.id,
          row.user_id,
          JSON.stringify({ state: "active", permissions: parsePermissions(row.permissions), endsAt: row.ends_at.toISOString() }),
          JSON.stringify({ state: "expired" }),
          now,
        ],
      );
    }

    await client.query("COMMIT");
    return { expiredCount: overdueRes.rows.length, releasedCases };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 管理员查看版主列表（/admin/moderators）。
 */
export async function listAdminModerators(params: {
  actor: AuthActor;
  categoryId?: string;
  page?: number;
  pageSize?: number;
  now?: Date;
}) {
  const db = getAppPool();
  const access = await authorize(params.actor, "admin:access", {}, { now: params.now, client: db });
  if (!access.allowed) {
    throw new AppError(access.code ?? "FORBIDDEN", { message: access.reason });
  }

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const values: unknown[] = [];
  if (params.categoryId) {
    values.push(params.categoryId);
    conditions.push(`ms."category_id" = $${values.length}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "moderator_scopes" ms ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const listValues = [...values, pageSize, offset];
  const res = await db.query<{
    id: string;
    user_id: string;
    username: string;
    display_name: string;
    category_id: string;
    category_slug: string;
    category_name: string;
    state: ModeratorScopeState;
    permissions: unknown;
    starts_at: Date;
    ends_at: Date;
    accept_until: Date;
    accepted_at: Date | null;
    public_note: string | null;
    reason: string;
  }>(
    `SELECT
       ms."id"::text,
       ms."user_id"::text,
       u."username",
       u."display_name",
       ms."category_id"::text,
       c."slug" AS category_slug,
       c."name" AS category_name,
       ms."state",
       ms."permissions",
       ms."starts_at",
       ms."ends_at",
       ms."accept_until",
       ms."accepted_at",
       ms."public_note",
       ms."reason"
     FROM "moderator_scopes" ms
     INNER JOIN "users" u ON u."id" = ms."user_id"
     INNER JOIN "categories" c ON c."id" = ms."category_id"
     ${whereSql}
     ORDER BY ms."updated_at" DESC, ms."id" DESC
     LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      categoryId: r.category_id,
      categorySlug: r.category_slug,
      categoryName: r.category_name,
      state: r.state,
      permissions: parsePermissions(r.permissions),
      startsAt: r.starts_at.toISOString(),
      endsAt: r.ends_at.toISOString(),
      acceptUntil: r.accept_until.toISOString(),
      acceptedAt: r.accepted_at ? r.accepted_at.toISOString() : null,
      publicNote: r.public_note,
      reason: r.reason,
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 审批楼主管理申请（docs/21，docs/23，R025）：
 * - decision = 'accept' | 'reject'
 * - 服务端再次核验原动作权限（lock/unlock -> mod:lock, move -> 双区 mod:move, pin -> mod:pin, feature -> mod:feature, remove -> mod:review）
 * - 严格利益冲突回避（403 RECUSAL_REQUIRED）
 */
export async function resolveTopicRequest(params: {
  actor: AuthActor;
  topicRequestId: string;
  decision: "accept" | "reject";
  reason: string;
  requestId: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "审批意见须为 5–500 个字符" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 预读涉及的分类 ID，统一按 categories(升序) -> topic_requests/topics 锁序，彻底避免死锁
    const preRes = await client.query<{
      kind: "lock" | "unlock" | "remove" | "move" | "pin" | "feature";
      target_category_id: string | null;
      topic_category_id: string;
    }>(
      `SELECT r."kind", r."target_category_id"::text, t."category_id"::text AS topic_category_id
       FROM "topic_requests" r
       INNER JOIN "topics" t ON t."id" = r."topic_id"
       WHERE r."id" = $1`,
      [params.topicRequestId],
    );
    const pre = preRes.rows[0];
    if (!pre) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的楼主申请" });
    }
    if (pre.kind === "move" && pre.target_category_id) {
      const catIds =
        BigInt(pre.topic_category_id) < BigInt(pre.target_category_id)
          ? [pre.topic_category_id, pre.target_category_id]
          : pre.topic_category_id === pre.target_category_id
            ? [pre.topic_category_id]
            : [pre.target_category_id, pre.topic_category_id];
      const catLockRes = await client.query<{ id: string; status: string }>(
        `SELECT "id"::text, "status" FROM "categories" WHERE "id" = ANY($1::bigint[]) ORDER BY "id" ASC FOR UPDATE`,
        [catIds],
      );
      const destCat = catLockRes.rows.find((row) => row.id === pre.target_category_id);
      if (params.decision === "accept" && (!destCat || destCat.status !== "active")) {
        throw new AppError("NOT_FOUND", { message: "目标分类不存在或已停用" });
      }
    }

    const reqRes = await client.query<{
      id: string;
      topic_id: string;
      author_id: string;
      kind: "lock" | "unlock" | "remove" | "move" | "pin" | "feature";
      target_category_id: string | null;
      status: string;
      topic_category_id: string;
      topic_author_id: string;
      topic_title: string;
    }>(
      `SELECT
         r."id"::text,
         r."topic_id"::text,
         r."author_id"::text,
         r."kind",
         r."target_category_id"::text,
         r."status",
         t."category_id"::text AS topic_category_id,
         t."author_id"::text AS topic_author_id,
         t."title" AS topic_title
       FROM "topic_requests" r
       INNER JOIN "topics" t ON t."id" = r."topic_id"
       WHERE r."id" = $1
       FOR UPDATE OF r, t`,
      [params.topicRequestId],
    );
    const tr = reqRes.rows[0];
    if (!tr) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的楼主申请" });
    }
    if (tr.status !== "submitted") {
      throw new AppError("VERSION_CONFLICT", { message: "该申请已处理或已撤回" });
    }

    let hasActiveGiveaway = false;
    if (tr.kind === "move" && params.decision === "accept") {
      const gaRes = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "giveaways" WHERE "topic_id" = $1 AND "state" = ANY($2::text[]) LIMIT 1`,
        [tr.topic_id, [...ACTIVE_GIVEAWAY_STATES]],
      );
      hasActiveGiveaway = gaRes.rows.length > 0;
    }

    const authAction =
      tr.kind === "lock" || tr.kind === "unlock"
        ? "mod:lock"
        : tr.kind === "move"
          ? "mod:move"
          : tr.kind === "pin"
            ? "mod:pin"
            : tr.kind === "feature"
              ? "mod:feature"
              : "mod:review";

    await assertAuthorized(
      params.actor,
      authAction,
      {
        authorId: tr.topic_author_id,
        categoryId: tr.topic_category_id,
        targetCategoryId: tr.target_category_id,
        hasActiveGiveaway,
      },
      { now, client },
    );

    if (params.decision === "accept") {
      if (tr.kind === "lock") {
        await client.query(`UPDATE "topics" SET "locked" = true, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`, [tr.topic_id, now]);
      } else if (tr.kind === "unlock") {
        await client.query(`UPDATE "topics" SET "locked" = false, "locked_until" = NULL, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`, [tr.topic_id, now]);
      } else if (tr.kind === "remove") {
        await client.query(`UPDATE "topics" SET "status" = 'removed', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`, [tr.topic_id, now]);
        // 移除主题时按 docs/21、docs/22 暂停关联活跃活动，避免留孤儿活动
        await client.query(
          `UPDATE "giveaways"
           SET "state" = 'paused', "version" = "version" + 1, "updated_at" = $2
           WHERE "topic_id" = $1
             AND "state" = ANY($3::text[])
             AND "state" <> 'paused'`,
          [tr.topic_id, now, [...ACTIVE_GIVEAWAY_STATES]],
        );
      } else if (tr.kind === "pin") {
        const communityCfg = await getEffectiveRuntimeSection("community");
        const maxCategoryPins = communityCfg.maxPinCount ?? MAX_CATEGORY_PINS;
        const pinCnt = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM "topics"
           WHERE "category_id" = $1 AND "pin_scope" = 'category' AND ("pin_until" IS NULL OR "pin_until" > $2) AND "id" <> $3`,
          [tr.topic_category_id, now, tr.topic_id],
        );
        if (Number(pinCnt.rows[0]?.cnt ?? 0) >= maxCategoryPins) {
          throw new AppError("VALIDATION_ERROR", {
            message: `每个分类最多同时置顶 ${maxCategoryPins} 条主题`,
          });
        }
        const defaultUntil = new Date(now.getTime() + 24 * 3600_000);
        await client.query(`UPDATE "topics" SET "pin_scope" = 'category', "pin_until" = $2, "version" = "version" + 1, "updated_at" = $3 WHERE "id" = $1`, [tr.topic_id, defaultUntil, now]);
      } else if (tr.kind === "feature") {
        await client.query(`UPDATE "topics" SET "featured" = true, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`, [tr.topic_id, now]);
      } else if (tr.kind === "move" && tr.target_category_id) {
        // 源/目标分类已于事务开头按 ID 升序锁定
        await client.query(
          `UPDATE "topics"
           SET "category_id" = $2, "featured" = false, "pin_scope" = NULL, "pin_until" = NULL,
               "version" = "version" + 1, "updated_at" = $3
           WHERE "id" = $1`,
          [tr.topic_id, tr.target_category_id, now],
        );
        await client.query(
          `UPDATE "cases"
           SET "category_id" = $2, "assignee_id" = NULL, "lease_until" = NULL,
               "status" = CASE WHEN "status" = 'claimed' THEN 'open' ELSE "status" END,
               "updated_at" = $3
           WHERE "status" IN ('open', 'claimed', 'appealed')
             AND (("kind" IN ('report_topic', 'risk_topic', 'turnstile_topic', 'topic_request') AND "resource_id" = $1)
               OR ("kind" IN ('report_comment', 'risk_comment', 'turnstile_comment') AND "resource_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = $1)))`,
          [tr.topic_id, tr.target_category_id, now],
        );
      }
    }

    const nextStatus = params.decision === "accept" ? "accepted" : "rejected";
    const updated = await client.query<{ version: string }>(
      `UPDATE "topic_requests"
       SET "status" = $2,
           "reviewer_id" = $3,
           "decision_reason" = $4,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1
       RETURNING "version"::text`,
      [tr.id, nextStatus, params.actor.id!, reason, now],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id!,
        `topic_request.${nextStatus}`,
        `topic_request:${tr.id}`,
        reason,
        JSON.stringify({ topicId: tr.topic_id, kind: tr.kind, decision: params.decision }),
        params.requestId,
      ],
    );

    await enqueueNotification(
      {
        recipientId: tr.author_id,
        eventKey: `topic_request:${tr.id}:${nextStatus}`,
        kind: "moderation",
        target: {
          topicId: tr.topic_id,
          title: `主题管理申请已${params.decision === "accept" ? "通过" : "驳回"}`,
          excerpt: reason.slice(0, 160),
          link: "/me/posts",
        },
      },
      client,
    );

    await enqueueDomainMailJob({
      client,
      userId: tr.author_id,
      template: "topic_request_result",
      eventKey: `mail:topic_request_result:${tr.id}:${nextStatus}`,
    });

    await client.query("COMMIT");
    return {
      id: tr.id,
      status: nextStatus,
      version: Number(updated.rows[0]!.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
