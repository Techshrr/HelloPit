import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { logger } from "@/lib/logger";
import { getSiteContextFallback } from "@/modules/identity/http-helpers";
import type { DbQueryable } from "@/modules/identity/session";
import { enqueueInvitePenaltyWarningMail } from "@/modules/invites/service";

export const INVITE_REVIEW_WINDOW_DAYS = 30;
export const INVITE_FREEZE_DAYS = 14;
export const INVITE_COORD_REP_PENALTY = -10;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 30 日内受邀人确认违规时，仅创建复核案件，**严禁自动连坐扣分或冻结邀请人**（docs/08）。
 */
export async function maybeCreateInviteReviewCase(
  client: PoolClient,
  params: {
    inviteeId: string;
    sourceCaseId: string;
    reason: string;
    requestId: string;
    now?: Date;
  },
): Promise<{ created: boolean; caseId: string | null; inviterId: string | null }> {
  const now = params.now ?? new Date();
  const redemptionRes = await client.query<{
    inviter_id: string;
    redeemed_at: Date;
  }>(
    `SELECT "inviter_id"::text, "redeemed_at"
     FROM "redemptions"
     WHERE "user_id" = $1
     LIMIT 1`,
    [params.inviteeId],
  );
  const redemption = redemptionRes.rows[0];
  if (!redemption) {
    return { created: false, caseId: null, inviterId: null };
  }

  const ageDays = (now.getTime() - redemption.redeemed_at.getTime()) / MS_PER_DAY;
  if (ageDays > INVITE_REVIEW_WINDOW_DAYS) {
    return { created: false, caseId: null, inviterId: redemption.inviter_id };
  }

  // 若已有未决复核案件，直接复用，不重复创建
  const existing = await client.query<{ id: string }>(
    `SELECT "id"::text
     FROM "cases"
     WHERE "kind" = 'invite_review'
       AND "resource_id" = $1
       AND "status" IN ('open', 'claimed', 'appealed')
     LIMIT 1`,
    [redemption.inviter_id],
  );
  if (existing.rows[0]) {
    return { created: false, caseId: existing.rows[0].id, inviterId: redemption.inviter_id };
  }

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO "cases"
       ("kind", "resource_id", "category_id", "status", "priority", "reason", "created_at", "updated_at")
     VALUES ('invite_review', $1, NULL, 'open', 10, $2, $3, $3)
     RETURNING "id"::text`,
    [
      redemption.inviter_id,
      `受邀人 30 日内确认违规（来源案件 #${params.sourceCaseId}），待人工复核是否存在协同行为`,
      now,
    ],
  );
  const reviewCaseId = inserted.rows[0]!.id;

  await client.query(
    `INSERT INTO "audit"
       ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
     VALUES (NULL, 'invite_review.case_created', $1, $2, $3::jsonb, $4, 'ok')`,
    [
      `case:${reviewCaseId}`,
      params.reason.slice(0, 500),
      JSON.stringify({
        inviterId: redemption.inviter_id,
        inviteeId: params.inviteeId,
        sourceCaseId: params.sourceCaseId,
        autoPenalty: false,
      }),
      params.requestId,
    ],
  );

  return { created: true, caseId: reviewCaseId, inviterId: redemption.inviter_id };
}

/**
 * 确认邀请协同作弊：仅按 case_id 唯一冻结发码 14 日、扣 10 信誉。
 */
export async function applyInviteCoordinationPenalty(
  client: PoolClient,
  params: {
    caseId: string;
    inviterId: string;
    actorId: string;
    reason: string;
    requestId: string;
    now?: Date;
  },
): Promise<{ freezeId: string | null; reputationApplied: boolean }> {
  const now = params.now ?? new Date();
  const endsAt = new Date(now.getTime() + INVITE_FREEZE_DAYS * MS_PER_DAY);

  // 1. 按 case_id 唯一写发码冻结（14 日）
  const existingFreeze = await client.query<{ id: string }>(
    `SELECT "id"::text
     FROM "restrictions"
     WHERE "case_id" = $1 AND "kind" = 'invite_freeze' AND "user_id" = $2
     LIMIT 1`,
    [params.caseId, params.inviterId],
  );
  let freezeId = existingFreeze.rows[0]?.id ?? null;
  if (!freezeId) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO "restrictions"
         ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at", "created_at", "updated_at")
       VALUES ($1, $2, NULL, 'invite_freeze', $3, $4, $3, $3)
       RETURNING "id"::text`,
      [params.inviterId, params.caseId, now, endsAt],
    );
    freezeId = ins.rows[0]!.id;
  }

  // 2. 按 source_key 唯一扣 10 信誉
  const sourceKey = `invite_coord:${params.caseId}`;
  const repRes = await client.query<{ id: string }>(
    `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT ("source_key") DO NOTHING
     RETURNING "id"::text`,
    [params.inviterId, sourceKey, INVITE_COORD_REP_PENALTY, `邀请协同违规（案件 #${params.caseId}）`, now],
  );
  const reputationApplied = repRes.rows.length > 0;
  if (reputationApplied) {
    await client.query(
      `UPDATE "users"
       SET "reputation" = "reputation" + $2, "updated_at" = $3
       WHERE "id" = $1`,
      [params.inviterId, INVITE_COORD_REP_PENALTY, now],
    );
  }

  await client.query(
    `INSERT INTO "audit"
       ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
     VALUES ($1, 'invite_review.confirmed', $2, $3, $4::jsonb, $5, 'ok')`,
    [
      params.actorId,
      `case:${params.caseId}`,
      params.reason.slice(0, 500),
      JSON.stringify({
        inviterId: params.inviterId,
        freezeId,
        endsAt: endsAt.toISOString(),
        reputationDelta: reputationApplied ? INVITE_COORD_REP_PENALTY : 0,
      }),
      params.requestId,
    ],
  );

  // 非致命入队强制系统邮件 invite_penalty_warning（SAVEPOINT 防邮件故障回滚主事务）
  const savepointName = "sp_invite_penalty_warning_mail";
  let savepointCreated = false;
  try {
    await client.query(`SAVEPOINT ${savepointName}`);
    savepointCreated = true;
    const inviterRes = await client.query<{ email: string | null }>(
      `SELECT "email" FROM "users" WHERE "id" = $1 AND "deleted_at" IS NULL LIMIT 1`,
      [params.inviterId],
    );
    const to = inviterRes.rows[0]?.email?.trim();
    if (to) {
      const siteCtx = getSiteContextFallback();
      await enqueueInvitePenaltyWarningMail(client, {
        userId: params.inviterId,
        to,
        caseId: params.caseId,
        siteName: siteCtx.siteName,
        contactEmail: siteCtx.contactEmail,
        appUrl: siteCtx.appUrl,
        timezone: siteCtx.timezone,
      });
    }
    await client.query(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (err) {
    if (savepointCreated) {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => {});
      await client.query(`RELEASE SAVEPOINT ${savepointName}`).catch(() => {});
    }
    logger.warn("invite_review.penalty_warning_mail_failed", {
      caseId: params.caseId,
      inviterId: params.inviterId,
      error: err,
    });
  }

  return { freezeId, reputationApplied };
}

/**
 * 申诉成功时逆转邀请协同处罚：撤销发码冻结、补回 10 信誉（幂等逆操作）。
 */
export async function reverseInviteCoordinationPenalty(
  client: PoolClient,
  params: {
    caseId: string;
    inviterId: string;
    actorId: string;
    reason: string;
    requestId: string;
    now?: Date;
  },
): Promise<{ freezesRevoked: number; reputationRestored: boolean }> {
  const now = params.now ?? new Date();

  const revRes = await client.query(
    `UPDATE "restrictions"
     SET "revoked_at" = $3, "updated_at" = $3
     WHERE "case_id" = $1 AND "user_id" = $2 AND "kind" = 'invite_freeze' AND "revoked_at" IS NULL`,
    [params.caseId, params.inviterId, now],
  );

  // 仅当确实发生过原扣分时才补回
  const origRep = await client.query<{ id: string }>(
    `SELECT "id"::text FROM "reputation_events" WHERE "source_key" = $1`,
    [`invite_coord:${params.caseId}`],
  );
  let reputationRestored = false;
  if (origRep.rows.length > 0) {
    const revKey = `invite_coord_rev:${params.caseId}`;
    const ins = await client.query<{ id: string }>(
      `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT ("source_key") DO NOTHING
       RETURNING "id"::text`,
      [
        params.inviterId,
        revKey,
        -INVITE_COORD_REP_PENALTY,
        `申诉改判撤销邀请协同扣分（案件 #${params.caseId}）`,
        now,
      ],
    );
    reputationRestored = ins.rows.length > 0;
    if (reputationRestored) {
      await client.query(
        `UPDATE "users"
         SET "reputation" = "reputation" + $2, "updated_at" = $3
         WHERE "id" = $1`,
        [params.inviterId, -INVITE_COORD_REP_PENALTY, now],
      );
    }
  }

  await client.query(
    `INSERT INTO "audit"
       ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
     VALUES ($1, 'invite_review.overturned', $2, $3, $4::jsonb, $5, 'ok')`,
    [
      params.actorId,
      `case:${params.caseId}`,
      params.reason.slice(0, 500),
      JSON.stringify({
        inviterId: params.inviterId,
        freezesRevoked: revRes.rowCount ?? 0,
        reputationRestored,
      }),
      params.requestId,
    ],
  );

  return { freezesRevoked: revRes.rowCount ?? 0, reputationRestored };
}

export async function getInviteReviewSummary(
  caseId: string,
  client?: DbQueryable,
): Promise<{ inviterId: string; caseId: string; frozen: boolean }> {
  const db = client ?? getAppPool();
  const cRes = await db.query<{ id: string; kind: string; resource_id: string }>(
    `SELECT "id"::text, "kind", "resource_id"::text FROM "cases" WHERE "id" = $1`,
    [caseId],
  );
  const c = cRes.rows[0];
  if (!c || c.kind !== "invite_review") {
    throw new AppError("NOT_FOUND", { message: "未找到邀请复核案件" });
  }
  const fRes = await db.query<{ id: string }>(
    `SELECT "id"::text FROM "restrictions" WHERE "case_id" = $1 AND "kind" = 'invite_freeze' AND "revoked_at" IS NULL LIMIT 1`,
    [caseId],
  );
  return { inviterId: c.resource_id, caseId, frozen: fRes.rows.length > 0 };
}
