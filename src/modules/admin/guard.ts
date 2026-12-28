import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { redactValue } from "@/lib/logger";
import {
  assertAuthorized,
  type AuthAction,
  type AuthActor,
  type AuthResource,
  type AuthorizeResult,
  type ModeratorScopeGrant,
} from "@/modules/identity/authorize";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import type { AuthenticatedSession, DbQueryable } from "@/modules/identity/session";

export const ADMIN_PAGE_SIZE = 25;

export function actorFromSession(session: AuthenticatedSession): AuthActor {
  return {
    id: session.user.id,
    role: session.user.role,
    status: session.user.status,
    mfaEnabled: session.user.mfaEnabled,
    recentlyElevated: session.recentlyElevated,
  };
}

/**
 * 后台路由统一鉴权守卫：
 * 1. 未登录返回 401 UNAUTHORIZED
 * 2. 需近期认证时若未提权则返回 403 REAUTH_REQUIRED
 * 3. 通过 authorize 实时查 PG 校验角色（普通用户 403 FORBIDDEN/SCOPE_DENIED）、
 *    二步验证（管理角色未开启 MFA 返回 403 MFA_REQUIRED）、辖区任期与最后一位所有者保护
 */
export async function requireAdminMfa(
  request: Request,
  options: {
    action?: AuthAction;
    resource?: AuthResource;
    requireRecentElevation?: boolean;
    appUrl?: string;
    client?: DbQueryable;
  } = {},
): Promise<{
  session: AuthenticatedSession;
  actor: AuthActor;
  decision: AuthorizeResult;
}> {
  const appUrl = options.appUrl ?? resolveAppUrl(request);
  const session = await requireAuthenticatedSession(request, {
    appUrl,
    requireRecentElevation: options.requireRecentElevation,
  });
  const actor = actorFromSession(session);
  const action = options.action ?? "admin:access";
  const decision = await assertAuthorized(actor, action, options.resource ?? {}, {
    client: options.client,
  });
  return { session, actor, decision };
}

export interface AdminAuditEntry {
  actorId: string | null;
  action: string;
  target: string;
  reason?: string | null;
  maskedDiff?: Record<string, unknown>;
  requestId: string;
  result: "ok" | "denied" | "error";
}

/**
 * 写入不可变审计日志（强制脱敏 maskedDiff，禁止记录完整正文、密码、密钥或令牌）。
 */
export async function writeAdminAudit(
  db: Pick<Pool | PoolClient, "query">,
  entry: AdminAuditEntry,
): Promise<void> {
  const safeDiff = entry.maskedDiff
    ? (redactValue(entry.maskedDiff) as Record<string, unknown>)
    : {};
  const safeReason =
    typeof entry.reason === "string" ? entry.reason.trim().slice(0, 500) : null;
  await db.query(
    `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    [
      entry.actorId,
      entry.action.slice(0, 64),
      entry.target.slice(0, 128),
      safeReason,
      JSON.stringify(safeDiff),
      entry.requestId.slice(0, 64),
      entry.result,
    ],
  );
}

export function normalizePage(page?: number, pageSize = ADMIN_PAGE_SIZE): {
  page: number;
  pageSize: number;
  offset: number;
} {
  const safePage = Math.max(1, Math.min(10_000, Math.trunc(page ?? 1)));
  const safeSize = Math.max(1, Math.min(100, Math.trunc(pageSize)));
  return {
    page: safePage,
    pageSize: safeSize,
    offset: (safePage - 1) * safeSize,
  };
}

/**
 * 获取用户当前生效的版主分类 ID 列表（实时查 PG）。
 */
export async function getActiveModeratorCategoryIds(
  userId: string,
  db: DbQueryable = getAppPool(),
  now: Date = new Date(),
): Promise<string[]> {
  const res = await db.query<{
    category_id: string;
    state: ModeratorScopeGrant["state"];
    starts_at: Date;
    ends_at: Date;
  }>(
    `SELECT "category_id"::text, "state", "starts_at", "ends_at"
     FROM "moderator_scopes"
     WHERE "user_id" = $1`,
    [userId],
  );
  return res.rows
    .filter(
      (r) =>
        r.state === "active" &&
        r.starts_at.getTime() <= now.getTime() &&
        r.ends_at.getTime() > now.getTime(),
    )
    .map((r) => r.category_id);
}

/**
 * 校验并解析版本号（适用于 PATCH If-Match；可选严格模式）。
 */
export function parseOptionalIfMatch(headerValue: string | null | undefined): number | null {
  const raw = headerValue?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith("W/") ? raw.slice(2).trim() : raw;
  const match = /^"(\d+)"$/.exec(normalized);
  if (!match || !match[1]) {
    throw new AppError("VALIDATION_ERROR", {
      message: 'If-Match 必须是带引号的正整数版本号，例如 "3"',
    });
  }
  const version = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "If-Match 版本号超出有效范围",
    });
  }
  return version;
}

export function assertVersionMatches(currentVersion: number, expectedVersion: number): void {
  if (currentVersion !== expectedVersion) {
    throw new AppError("VERSION_CONFLICT", {
      message: "资源已被更新，请刷新后重试",
      details: { currentVersion, expectedVersion },
    });
  }
}

export async function withPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
