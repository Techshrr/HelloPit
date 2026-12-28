import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { redactValue } from "@/lib/logger";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { normalizePage, withPgTransaction, writeAdminAudit } from "./guard";

export interface AdminJobRowDto {
  id: string;
  eventKey: string;
  kind: string;
  aggregateId: string;
  revision: number;
  state: "pending" | "leased" | "done" | "retry" | "dead";
  attempts: number;
  nextAt: string;
  leaseUntil: string | null;
  createdAt: string;
  payloadSummary: Record<string, unknown>;
}

/**
 * 后台任务列表（GET /api/admin/jobs）：
 * - 管理员或所有者 + MFA 只读查看
 * - payload 经过敏感字段脱敏
 */
export async function listAdminJobs(params: {
  actor: AuthActor;
  status?: "pending" | "leased" | "done" | "retry" | "dead";
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminJobRowDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "audit:read");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE "state" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "outbox" ${whereSql}`,
      values,
    ),
    pool.query<{
      id: string;
      event_key: string;
      kind: string;
      aggregate_id: string;
      revision: string;
      payload: unknown;
      state: AdminJobRowDto["state"];
      attempts: number;
      next_at: Date;
      lease_until: Date | null;
      created_at: Date;
    }>(
      `SELECT
         "id"::text,
         "event_key",
         "kind",
         "aggregate_id"::text,
         "revision"::text,
         "payload",
         "state",
         "attempts",
         "next_at",
         "lease_until",
         "created_at"
       FROM "outbox"
       ${whereSql}
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminJobRowDto[] = rowsRes.rows.slice(0, pageSize).map((r) => {
    const safePayload =
      r.payload && typeof r.payload === "object" && !Array.isArray(r.payload)
        ? (redactValue(r.payload) as Record<string, unknown>)
        : {};
    return {
      id: r.id,
      eventKey: r.event_key,
      kind: r.kind,
      aggregateId: r.aggregate_id,
      revision: Number(r.revision),
      state: r.state,
      attempts: r.attempts,
      nextAt: r.next_at.toISOString(),
      leaseUntil: r.lease_until ? r.lease_until.toISOString() : null,
      createdAt: r.created_at.toISOString(),
      payloadSummary: safePayload,
    };
  });

  return { items, page, pageSize, hasMore, total };
}

/**
 * 死信任务幂等重放（POST /api/admin/jobs/[id]/retry）：
 * - 严格仅 owner + MFA + 近期二步
 * - 仅允许 dead / retry 重放；已 pending 幂等返回；done / leased 拒绝 409
 */
export async function retryDeadJob(params: {
  actor: AuthActor;
  jobId: string;
  reason: string;
  requestId: string;
}): Promise<{ id: string; status: "queued"; kind: string }> {
  await assertAuthorized(params.actor, "audit:replay");

  return withPgTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      kind: string;
      state: AdminJobRowDto["state"];
      attempts: number;
    }>(
      `SELECT "id"::text, "kind", "state", "attempts"
       FROM "outbox"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.jobId],
    );
    const job = res.rows[0];
    if (!job) {
      throw new AppError("NOT_FOUND", { message: "后台任务不存在" });
    }

    if (job.state === "pending") {
      return { id: job.id, status: "queued", kind: job.kind };
    }
    if (job.state !== "dead" && job.state !== "retry") {
      throw new AppError("VERSION_CONFLICT", {
        message: `当前状态 ${job.state} 不支持重放，仅允许 dead 或 retry 任务`,
      });
    }

    await client.query(
      `UPDATE "outbox"
       SET "state" = 'pending',
           "attempts" = 0,
           "lease_until" = NULL,
           "next_at" = now(),
           "updated_at" = now()
       WHERE "id" = $1`,
      [job.id],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "jobs.dead_letter.retry",
      target: `outbox:${job.id}`,
      reason: params.reason,
      maskedDiff: {
        kind: job.kind,
        previousState: job.state,
        previousAttempts: job.attempts,
        nextState: "pending",
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: job.id, status: "queued", kind: job.kind };
  });
}
