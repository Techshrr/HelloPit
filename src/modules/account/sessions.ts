import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { revokeAllSessions, revokeSession } from "@/modules/identity/session";

export interface SessionListItem {
  id: string;
  agentLabel: string;
  seenAt: string;
  expiresAt: string;
  current: boolean;
  elevated: boolean;
}

export async function listUserActiveSessions(params: {
  userId: string;
  currentSessionId: string;
  page?: number;
  pageSize?: number;
  now?: Date;
}): Promise<{
  items: SessionListItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}> {
  const pool = getAppPool();
  const now = params.now ?? new Date();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const res = await pool.query<{
    id: string;
    agent_label: string;
    seen_at: Date;
    expires_at: Date;
    elevated_at: Date | null;
  }>(
    `SELECT s."id"::text, s."agent_label", s."seen_at", s."expires_at", s."elevated_at"
     FROM "user_sessions" s
     INNER JOIN "users" u ON u."id" = s."user_id"
     WHERE s."user_id" = $1
       AND s."revoked_at" IS NULL
       AND s."epoch" = u."auth_epoch"
       AND s."expires_at" > $2
       AND s."absolute_at" > $2
     ORDER BY (s."id" = $3::bigint) DESC, s."seen_at" DESC, s."id" DESC
     LIMIT $4 OFFSET $5`,
    [params.userId, now, params.currentSessionId, pageSize + 1, offset],
  );

  const hasMore = res.rows.length > pageSize;
  const items: SessionListItem[] = res.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    agentLabel: r.agent_label,
    seenAt: r.seen_at.toISOString(),
    expiresAt: r.expires_at.toISOString(),
    current: r.id === params.currentSessionId,
    elevated: Boolean(
      r.elevated_at && now.getTime() - r.elevated_at.getTime() <= 5 * 60_000,
    ),
  }));

  return { items, page, pageSize, hasMore };
}

export async function revokeOwnSession(params: {
  userId: string;
  targetSessionId: string;
  now?: Date;
}): Promise<{ ok: true }> {
  const revoked = await revokeSession(params.targetSessionId, params.userId, {
    now: params.now,
  });
  if (!revoked) {
    throw new AppError("NOT_FOUND", { message: "指定会话不存在或已退出" });
  }
  return { ok: true };
}

export async function revokeAllOwnSessions(params: {
  userId: string;
  recentlyElevated: boolean;
  now?: Date;
}): Promise<{ ok: true; revokedCount: number; authEpoch: number }> {
  if (!params.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "撤销全部设备需要 5 分钟内完成近期认证",
    });
  }
  const result = await revokeAllSessions(params.userId, { now: params.now });
  return { ok: true, ...result };
}
