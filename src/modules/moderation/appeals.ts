import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, authorize, type AuthActor } from "@/modules/identity/authorize";
import { enqueueNotification } from "@/modules/notifications/service";
import {
  CONFIRMED_SPAM_REP_PENALTY,
  conflictContextToAuthResource,
  resolveCaseConflictContext,
} from "./cases";
import { reverseInviteCoordinationPenalty } from "./invite-review";

export const APPEAL_WINDOW_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

/**
 * 提交站内申诉（M5-05，Q036）：
 * - 仅本人（案件关联被处置人/内容作者）
 * - 裁决后 14 日内有效，逾期仍提示联系渠道
 * - 每案至多一次申诉（appeals_case_id_uq）
 */
export async function createAppeal(params: {
  actor: AuthActor;
  caseId: string;
  statement: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; caseId: string; status: "submitted"; version: number }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const statement = params.statement.trim();
  if (statement.length < 10 || statement.length > 2000) {
    throw new AppError("VALIDATION_ERROR", {
      message: "申诉说明须为 10–2000 个字符",
      details: { field: "statement" },
    });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      status: string;
      decision: string | null;
      decided_at: Date | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text,
              "assignee_id"::text, "status", "decision", "decided_at"
       FROM "cases" WHERE "id" = $1 FOR UPDATE`,
      [params.caseId],
    );
    const c = cRes.rows[0];
    if (!c) {
      throw new AppError("NOT_FOUND", { message: "未找到对应案件" });
    }

    const ctx = await resolveCaseConflictContext(client, {
      id: c.id,
      kind: c.kind,
      resourceId: c.resource_id,
      categoryId: c.category_id,
      assigneeId: c.assignee_id,
      decidedAt: c.decided_at,
    });

    // 仅本人可申诉，避免泄漏他人案件状态
    if (!ctx.reportedUserId || ctx.reportedUserId !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到可申诉的本人案件" });
    }

    if (c.status !== "resolved" || c.decision !== "confirm" || !c.decided_at) {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅已确认违规的裁决支持发起申诉",
      });
    }

    const elapsedDays = (now.getTime() - c.decided_at.getTime()) / MS_PER_DAY;
    if (elapsedDays > APPEAL_WINDOW_DAYS) {
      throw new AppError("TOKEN_EXPIRED", {
        message: `站内申诉仅限裁决后 ${APPEAL_WINDOW_DAYS} 日内提交；逾期仍可通过页脚联系邮箱发起人工复核`,
        details: {
          appealWindowDays: APPEAL_WINDOW_DAYS,
          contactChannel: process.env.SITE_CONTACT_EMAIL?.trim() || "support@example.invalid",
        },
      });
    }

    let appealId: string;
    let version = 1;
    try {
      const ins = await client.query<{ id: string; version: string }>(
        `INSERT INTO "appeals"
           ("case_id", "appellant_id", "statement", "status", "created_at", "updated_at")
         VALUES ($1, $2, $3, 'submitted', $4, $4)
         RETURNING "id"::text, "version"::text`,
        [c.id, params.actor.id, statement, now],
      );
      appealId = ins.rows[0]!.id;
      version = Number(ins.rows[0]!.version);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("VERSION_CONFLICT", { message: "该案件已提交过申诉，请等待复核结果" });
      }
      throw err;
    }

    // 更新案件为 appealed 并清空原租约以便无冲突复核人领取
    await client.query(
      `UPDATE "cases"
       SET "status" = 'appealed',
           "assignee_id" = NULL,
           "lease_until" = NULL,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [c.id, now],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'appeal.create', $2, '用户发起申诉', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `appeal:${appealId}`,
        JSON.stringify({ caseId: c.id }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return { id: appealId, caseId: c.id, status: "submitted", version };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 用户查看自己的申诉列表。
 */
export async function listMyAppeals(params: {
  actor: AuthActor;
  page?: number;
  pageSize?: number;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "appeals" WHERE "appellant_id" = $1`,
    [params.actor.id],
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const res = await db.query<{
    id: string;
    case_id: string;
    case_kind: string;
    statement: string;
    status: string;
    result: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       a."id"::text,
       a."case_id"::text,
       c."kind" AS case_kind,
       a."statement",
       a."status",
       a."result",
       a."created_at",
       a."updated_at"
     FROM "appeals" a
     INNER JOIN "cases" c ON c."id" = a."case_id"
     WHERE a."appellant_id" = $1
     ORDER BY a."created_at" DESC, a."id" DESC
     LIMIT $2 OFFSET $3`,
    [params.actor.id, pageSize, offset],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      caseKind: r.case_kind,
      statement: r.statement,
      status: r.status,
      result: r.result,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 查看单条申诉详情（严格仅本人可见，他人返回 404）。
 */
export async function getMyAppealById(params: {
  actor: AuthActor;
  appealId: string;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const db = getAppPool();
  const res = await db.query<{
    id: string;
    case_id: string;
    case_kind: string;
    case_decision: string | null;
    case_reason: string | null;
    appellant_id: string;
    statement: string;
    status: string;
    result: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       a."id"::text,
       a."case_id"::text,
       c."kind" AS case_kind,
       c."decision" AS case_decision,
       c."reason" AS case_reason,
       a."appellant_id"::text,
       a."statement",
       a."status",
       a."result",
       a."created_at",
       a."updated_at"
     FROM "appeals" a
     INNER JOIN "cases" c ON c."id" = a."case_id"
     WHERE a."id" = $1`,
    [params.appealId],
  );
  const row = res.rows[0];
  if (!row || row.appellant_id !== params.actor.id) {
    throw new AppError("NOT_FOUND", { message: "申诉记录不存在" });
  }
  return {
    id: row.id,
    caseId: row.case_id,
    caseKind: row.case_kind,
    caseDecision: row.case_decision,
    caseReason: row.case_reason,
    statement: row.statement,
    status: row.status,
    result: row.result,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * 管理员查看申诉队列。
 */
export async function listAdminAppeals(params: {
  actor: AuthActor;
  status?: "submitted" | "reviewing" | "resolved";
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
  if (params.status) {
    values.push(params.status);
    conditions.push(`a."status" = $${values.length}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "appeals" a ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const listValues = [...values, pageSize, offset];
  const res = await db.query<{
    id: string;
    case_id: string;
    case_kind: string;
    appellant_id: string;
    statement: string;
    status: string;
    reviewer_id: string | null;
    result: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       a."id"::text,
       a."case_id"::text,
       c."kind" AS case_kind,
       a."appellant_id"::text,
       a."statement",
       a."status",
       a."reviewer_id"::text,
       a."result",
       a."created_at",
       a."updated_at"
     FROM "appeals" a
     INNER JOIN "cases" c ON c."id" = a."case_id"
     ${whereSql}
     ORDER BY a."created_at" ASC, a."id" ASC
     LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      caseKind: r.case_kind,
      appellantId: r.appellant_id,
      statement: r.statement,
      status: r.status,
      reviewerId: r.reviewer_id,
      result: r.result,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 复核裁决申诉（uphold / overturn）：
 * - 原裁决者强回避 `403 RECUSAL_REQUIRED`（含 admin/owner，R028）
 * - overturn 执行完整逆操作：恢复内容可见性/展开折叠、逆转信誉扣分、撤销限制/发码冻结、写逆向审计和通知
 */
export async function resolveAppeal(params: {
  actor: AuthActor;
  appealId: string;
  decision: "uphold" | "overturn";
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<{
  id: string;
  caseId: string;
  status: "resolved";
  decision: "uphold" | "overturn";
  reputationRestored: boolean;
  visibilityRestored: boolean;
  restrictionsRevoked: number;
}> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "复核说明须为 5–500 个字符" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const aRes = await client.query<{
      id: string;
      case_id: string;
      appellant_id: string;
      status: string;
    }>(
      `SELECT "id"::text, "case_id"::text, "appellant_id"::text, "status"
       FROM "appeals" WHERE "id" = $1 FOR UPDATE`,
      [params.appealId],
    );
    const appeal = aRes.rows[0];
    if (!appeal) {
      throw new AppError("NOT_FOUND", { message: "申诉记录不存在" });
    }
    if (appeal.status === "resolved") {
      throw new AppError("VERSION_CONFLICT", { message: "该申诉已复核结案" });
    }

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      decided_at: Date | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text, "assignee_id"::text, "decided_at"
       FROM "cases" WHERE "id" = $1 FOR UPDATE`,
      [appeal.case_id],
    );
    const c = cRes.rows[0]!;

    // 关键：强制查原裁决者，原裁决者本人绝不可复核自己案件的申诉（403 RECUSAL_REQUIRED, R028）
    const conflictCtx = await resolveCaseConflictContext(
      client,
      {
        id: c.id,
        kind: c.kind,
        resourceId: c.resource_id,
        categoryId: c.category_id,
        assigneeId: c.assignee_id,
        decidedAt: c.decided_at,
      },
      { includeOriginalDecider: true },
    );

    await assertAuthorized(
      params.actor,
      "appeal:decide",
      conflictContextToAuthResource(conflictCtx),
      { now, client },
    );

    await client.query(
      `UPDATE "appeals"
       SET "status" = 'resolved',
           "reviewer_id" = $2,
           "result" = $3,
           "version" = "version" + 1,
           "updated_at" = $4
       WHERE "id" = $1`,
      [appeal.id, params.actor.id!, params.decision, now],
    );

    await client.query(
      `UPDATE "cases"
       SET "status" = 'resolved',
           "decision" = $2,
           "reason" = $3,
           "assignee_id" = $4,
           "lease_until" = NULL,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [c.id, params.decision, reason, params.actor.id!, now],
    );

    let reputationRestored = false;
    let visibilityRestored = false;
    let restrictionsRevoked = 0;

    if (params.decision === "overturn") {
      if (c.kind === "invite_review") {
        const rev = await reverseInviteCoordinationPenalty(client, {
          caseId: c.id,
          inviterId: c.resource_id,
          actorId: params.actor.id!,
          reason,
          requestId: params.requestId,
          now,
        });
        reputationRestored = rev.reputationRestored;
        restrictionsRevoked = rev.freezesRevoked;
      } else {
        // 1. 恢复内容可见性
        if (conflictCtx.targetType === "comment") {
          const r = await client.query(
            `UPDATE "comments"
             SET "status" = CASE WHEN "status" = 'hidden' THEN 'published' ELSE "status" END,
                 "collapsed" = false,
                 "version" = "version" + 1,
                 "updated_at" = $2
             WHERE "id" = $1 AND "floor" IS NOT NULL`,
            [c.resource_id, now],
          );
          visibilityRestored = (r.rowCount ?? 0) > 0;
        } else if (conflictCtx.targetType === "topic") {
          const r = await client.query(
            `UPDATE "topics"
             SET "status" = CASE WHEN "status" = 'hidden' THEN 'published' ELSE "status" END,
                 "version" = "version" + 1,
                 "updated_at" = $2
             WHERE "id" = $1`,
            [c.resource_id, now],
          );
          visibilityRestored = (r.rowCount ?? 0) > 0;
        }

        // 2. 撤销关联限制
        const restRes = await client.query(
          `UPDATE "restrictions"
           SET "revoked_at" = $2, "updated_at" = $2
           WHERE "case_id" = $1 AND "revoked_at" IS NULL`,
          [c.id, now],
        );
        restrictionsRevoked = restRes.rowCount ?? 0;

        // 3. 逆转确认灌水信誉扣分
        if (conflictCtx.reportedUserId) {
          const origRep = await client.query<{ id: string }>(
            `SELECT "id"::text FROM "reputation_events" WHERE "source_key" = $1`,
            [`case_confirm_spam:${c.id}`],
          );
          if (origRep.rows.length > 0) {
            const revKey = `case_overturn_spam:${c.id}`;
            const ins = await client.query<{ id: string }>(
              `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason", "created_at", "updated_at")
               VALUES ($1, $2, $3, $4, $5, $5)
               ON CONFLICT ("source_key") DO NOTHING
               RETURNING "id"::text`,
              [
                conflictCtx.reportedUserId,
                revKey,
                -CONFIRMED_SPAM_REP_PENALTY,
                `申诉改判撤销案件 #${c.id} 信誉扣分`,
                now,
              ],
            );
            reputationRestored = ins.rows.length > 0;
            if (reputationRestored) {
              await client.query(
                `UPDATE "users"
                 SET "reputation" = "reputation" + $2, "updated_at" = $3
                 WHERE "id" = $1`,
                [conflictCtx.reportedUserId, -CONFIRMED_SPAM_REP_PENALTY, now],
              );
            }
          }
        }
      }
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id!,
        params.decision === "overturn" ? "appeal.overturned" : "appeal.upheld",
        `appeal:${appeal.id}`,
        reason,
        JSON.stringify({
          caseId: c.id,
          decision: params.decision,
          reputationRestored,
          visibilityRestored,
          restrictionsRevoked,
        }),
        params.requestId,
      ],
    );

    await enqueueNotification(
      {
        recipientId: appeal.appellant_id,
        eventKey: `mod:appeal_resolved:${appeal.id}`,
        kind: "moderation",
        target: {
          title: params.decision === "overturn" ? "你的申诉已通过并改判" : "你的申诉维持原判",
          excerpt: reason.slice(0, 160),
          link: `/appeals/${appeal.id}`,
        },
      },
      client,
    );

    await client.query("COMMIT");
    return {
      id: appeal.id,
      caseId: c.id,
      status: "resolved",
      decision: params.decision,
      reputationRestored,
      visibilityRestored,
      restrictionsRevoked,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
