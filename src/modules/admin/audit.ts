import { getAppPool } from "@/db/client";
import { redactValue } from "@/lib/logger";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { stripSecretKeys } from "@/modules/site";
import { normalizePage } from "./guard";

export interface AuditListItemDto {
  id: string;
  time: string;
  actorId: string | null;
  actorUsername: string | null;
  actorRole: string | null;
  action: string;
  target: string;
  result: "ok" | "denied" | "error";
  requestId: string;
  reason: string | null;
  maskedDiff: Record<string, unknown>;
}

/**
 * 清理审计差异对象：剔除敏感键并对正文/令牌类字段二次脱敏。
 */
export function sanitizeAuditDiff(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const stripped = stripSecretKeys(raw);
  const redacted = redactValue(stripped);
  if (!redacted || typeof redacted !== "object" || Array.isArray(redacted)) {
    return {};
  }
  return redacted as Record<string, unknown>;
}

/**
 * 只读审计日志检索（GET /api/admin/audit）：
 * - 仅管理员或所有者 + MFA
 * - 支持按 target（前缀/包含）、actor（操作者 ID）、page 过滤
 * - 严禁返回密码、密钥、令牌或完整正文
 */
export async function listAuditLogs(params: {
  actor: AuthActor;
  target?: string;
  actorFilter?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AuditListItemDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "audit:read");

  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.target && params.target.trim().length > 0) {
    values.push(`%${params.target.trim()}%`);
    conditions.push(`a."target" ILIKE $${values.length}`);
  }
  if (params.actorFilter && params.actorFilter.trim().length > 0) {
    values.push(params.actorFilter.trim());
    conditions.push(`a."actor_id" = $${values.length}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const pool = getAppPool();

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "audit" a ${whereSql}`,
      values,
    ),
    pool.query<{
      id: string;
      actor_id: string | null;
      actor_username: string | null;
      actor_role: string | null;
      action: string;
      target: string;
      reason: string | null;
      masked_diff: unknown;
      request_id: string;
      result: "ok" | "denied" | "error";
      created_at: Date;
    }>(
      `SELECT
         a."id"::text,
         a."actor_id"::text,
         u."username" AS actor_username,
         u."role" AS actor_role,
         a."action",
         a."target",
         a."reason",
         a."masked_diff",
         a."request_id",
         a."result",
         a."created_at"
       FROM "audit" a
       LEFT JOIN "users" u ON u."id" = a."actor_id"
       ${whereSql}
       ORDER BY a."created_at" DESC, a."id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AuditListItemDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    time: r.created_at.toISOString(),
    actorId: r.actor_id,
    actorUsername: r.actor_username,
    actorRole: r.actor_role,
    action: r.action,
    target: r.target,
    result: r.result,
    requestId: r.request_id,
    reason: r.reason,
    maskedDiff: sanitizeAuditDiff(r.masked_diff),
  }));

  return { items, page, pageSize, hasMore, total };
}
