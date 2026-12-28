import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { parseRulesSnapshot } from "@/modules/giveaways/service";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import {
  getGiveawayStockSummary,
  lockAndVerifyPrizeUnitsOnApprove,
} from "./stock";

export type ReviewDecision = "approve" | "return" | "pause" | "resume" | "cancel";

/**
 * 审核与生命周期管控（M5-11，X016）：
 * - approve / return / pause / resume / cancel
 * - 普通活动严禁主办人自审（403 RECUSAL_REQUIRED 并写审计）
 * - 单人站点官方活动唯一例外：仅当 official=true 且 owner=actor 时，须
 *   role='owner' + 近期二步 + 无其他在任无冲突 admin + confirmSoloOfficial=true + 公开标注 + 审计
 * - 审核通过锁定规则与库存，数字码库存不足拒审
 * - 已开奖后禁止取消重抽（409 DRAW_ALREADY_COMMITTED）
 */
export async function reviewGiveaway(params: {
  actor: AuthActor;
  giveawayId: string;
  decision: ReviewDecision;
  reason: string;
  ifMatchHeader?: string | null;
  confirmSoloOfficial?: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: string; soloOfficialPublish?: boolean }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "审核或变更抽奖活动状态须完成近期二步认证",
    });
  }
  const reason = params.reason.trim();
  if (reason.length < 5) {
    throw new AppError("VALIDATION_ERROR", {
      message: "审核理由至少 5 个字符",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 预读 topic_id 遵守 主题 → 活动 锁序
    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    if (!metaRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    if (metaRes.rows[0].topic_id) {
      await client.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [
        metaRes.rows[0].topic_id,
      ]);
    }

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      reviewer_id: string | null;
      topic_id: string | null;
      title: string;
      official: boolean;
      entry_mode: string;
      allow_op: boolean;
      state: string;
      starts_at: Date;
      closes_at: Date;
      draw_at: Date;
      rules_revision: string;
      rules_snapshot: unknown;
      version: string;
    }>(
      `SELECT
         "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text, "title",
         "official", "entry_mode", "allow_op", "state",
         "starts_at", "closes_at", "draw_at",
         "rules_revision"::text, "rules_snapshot", "version"::text
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }

    // 校验是否为该活动参抽人（审核人禁止参抽）
    const enteredRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "user_id" = $2 AND "state" <> 'withdrawn'
       LIMIT 1`,
      [ga.id, params.actor.id],
    );
    const participantIds = enteredRes.rows[0] ? [params.actor.id] : [];

    // 实时检查角色/MFA，处理单人站点官方例外
    let soloOfficialPublish = false;
    const isSelfReview = ga.owner_id === params.actor.id;

    if (isSelfReview && params.decision === "approve") {
      if (!ga.official) {
        // 普通活动严禁自审：记录回避审计后返回 403 RECUSAL_REQUIRED（X016）
        await client.query(
          `INSERT INTO "audit"
             ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES ($1, 'giveaway.review.recusal', $2, $3, $4::jsonb, $5, 'denied')`,
          [
            params.actor.id,
            `giveaway:${ga.id}`,
            "主办人试图自审普通活动，已按利益冲突回避原则拒绝",
            JSON.stringify({ decision: params.decision, official: false }),
            params.requestId,
          ],
        );
        await client.query("COMMIT");
        throw new AppError("RECUSAL_REQUIRED", {
          message: "活动主办人不得自审本人发起的普通活动，须移交其他无冲突管理员审核",
        });
      }

      // 官方活动单人站点唯一例外核验
      const otherAdminRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM "users"
         WHERE "id" <> $1
           AND "role" IN ('admin', 'owner')
           AND "status" = 'active'`,
        [params.actor.id],
      );
      const otherAdminCount = Number(otherAdminRes.rows[0]?.cnt ?? 0);

      if (otherAdminCount > 0) {
        await client.query(
          `INSERT INTO "audit"
             ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES ($1, 'giveaway.review.recusal', $2, $3, $4::jsonb, $5, 'denied')`,
          [
            params.actor.id,
            `giveaway:${ga.id}`,
            "站点存在其他无冲突管理员，官方活动亦须移交他人审核",
            JSON.stringify({ decision: params.decision, official: true, otherAdminCount }),
            params.requestId,
          ],
        );
        await client.query("COMMIT");
        throw new AppError("RECUSAL_REQUIRED", {
          message: "站点存在其他活跃管理员，官方活动须由另一名无冲突管理员审核",
        });
      }

      // 须 owner + MFA + 近期二步
      await assertAuthorized(
        params.actor,
        "giveaway:publish_official",
        { isOfficialGiveaway: true },
        { client, now: dbNow },
      );

      if (!params.confirmSoloOfficial) {
        throw new AppError("VALIDATION_ERROR", {
          message: "单人站点发布官方活动须显式确认公开标注与自审回避例外（confirmSoloOfficial: true）",
        });
      }

      soloOfficialPublish = true;
    } else {
      try {
        await assertAuthorized(
          params.actor,
          "giveaway:review",
          {
            organizerId: ga.owner_id,
            participantIds,
            isOfficialGiveaway: ga.official,
          },
          { client, now: dbNow },
        );
      } catch (err) {
        if (err instanceof AppError && err.code === "RECUSAL_REQUIRED") {
          await client.query(
            `INSERT INTO "audit"
               ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
             VALUES ($1, 'giveaway.review.recusal', $2, $3, $4::jsonb, $5, 'denied')`,
            [
              params.actor.id,
              `giveaway:${ga.id}`,
              err.message,
              JSON.stringify({ decision: params.decision, official: ga.official }),
              params.requestId,
            ],
          );
          await client.query("COMMIT");
        }
        throw err;
      }
    }

    if (params.ifMatchHeader !== undefined && params.ifMatchHeader !== null) {
      assertIfMatch(params.ifMatchHeader, Number(ga.version));
    }

    // 查是否已提交开奖
    const drawRes = await client.query<{ state: string }>(
      `SELECT "state" FROM "draws" WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    const hasCommittedDraw =
      drawRes.rows[0]?.state === "committed" || drawRes.rows[0]?.state === "insufficient";

    let nextState = ga.state;
    let nextSnapshot: unknown = ga.rules_snapshot;
    let reviewerIdToSet = ga.reviewer_id;

    switch (params.decision) {
      case "approve": {
        if (ga.state !== "submitted") {
          throw new AppError("VERSION_CONFLICT", {
            message: "仅待审核（submitted）状态的活动可执行通过审核",
            details: { state: ga.state },
          });
        }
        if (dbNow.getTime() >= ga.closes_at.getTime()) {
          throw new AppError("ENTRY_CLOSED", {
            message: "活动报名截止时间已过，无法通过审核，请退回修改排期",
          });
        }

        // 若官方活动关联他人主题，复核当前版本授权
        if (ga.official && ga.topic_id) {
          const tRes = await client.query<{ author_id: string }>(
            `SELECT "author_id"::text FROM "topics" WHERE "id" = $1`,
            [ga.topic_id],
          );
          const topicAuthorId = tRes.rows[0]?.author_id;
          if (topicAuthorId && topicAuthorId !== ga.owner_id) {
            const pRes = await client.query<{ decision: string }>(
              `SELECT "decision"
               FROM "topic_permissions"
               WHERE "giveaway_id" = $1 AND "rules_revision" = $2`,
              [ga.id, ga.rules_revision],
            );
            if (pRes.rows[0]?.decision !== "accepted") {
              throw new AppError("RULES_CHANGED", {
                message: "关联主题楼主尚未同意当前规则版本授权，不能通过审核",
              });
            }
          }
        }

        // 核验数字码库存并锁定/补齐全部奖品单位
        await lockAndVerifyPrizeUnitsOnApprove(client, ga.id, ga.rules_snapshot, dbNow);

        reviewerIdToSet = params.actor.id;
        nextState = dbNow.getTime() >= ga.starts_at.getTime() ? "open" : "scheduled";

        if (soloOfficialPublish) {
          const baseSnap = (parseRulesSnapshot(ga.rules_snapshot) ?? {}) as Record<string, unknown>;
          nextSnapshot = {
            ...baseSnap,
            soloOfficialPublish: true,
            soloPublishedBy: params.actor.id,
            soloPublishedAt: dbNow.toISOString(),
            soloPublishNotice: "单人站点官方发布例外：已显式确认并公开标注，主办/审核/履约人员禁止参抽",
          };
        }
        break;
      }

      case "return": {
        if (ga.state !== "submitted") {
          throw new AppError("VERSION_CONFLICT", {
            message: "仅待审核（submitted）状态的活动可退回修改",
            details: { state: ga.state },
          });
        }
        nextState = "rejected";
        reviewerIdToSet = params.actor.id;
        break;
      }

      case "pause": {
        if (!["scheduled", "open", "frozen"].includes(ga.state)) {
          throw new AppError("VERSION_CONFLICT", {
            message: "仅排期中、进行中或已冻结未开奖的活动可暂停",
            details: { state: ga.state },
          });
        }
        if (hasCommittedDraw) {
          throw new AppError("DRAW_ALREADY_COMMITTED", {
            message: "活动已完成开奖，不可暂停或更改开奖状态",
          });
        }
        nextState = "paused";
        break;
      }

      case "resume": {
        if (ga.state !== "paused") {
          throw new AppError("VERSION_CONFLICT", {
            message: "仅已暂停（paused）的活动可恢复",
            details: { state: ga.state },
          });
        }
        if (dbNow.getTime() < ga.starts_at.getTime()) {
          nextState = "scheduled";
        } else if (dbNow.getTime() < ga.closes_at.getTime()) {
          nextState = "open";
        } else {
          nextState = "frozen";
        }
        break;
      }

      case "cancel": {
        if (hasCommittedDraw || ["drawn", "fulfilling", "closed"].includes(ga.state)) {
          throw new AppError("DRAW_ALREADY_COMMITTED", {
            message: "活动已完成开奖，不得取消或重抽；履约争议请转案件中心处理",
          });
        }
        if (ga.state === "cancelled" || ga.state === "draft") {
          throw new AppError("VERSION_CONFLICT", {
            message: "当前状态不支持取消",
            details: { state: ga.state },
          });
        }
        nextState = "cancelled";
        // 释放库存单位
        await client.query(
          `UPDATE "prize_units"
           SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
           WHERE "giveaway_id" = $1 AND "state" IN ('stock', 'reserved')`,
          [ga.id, dbNow],
        );
        break;
      }
    }

    const updated = await client.query<{ version: string }>(
      `UPDATE "giveaways"
       SET "state" = $2,
           "reviewer_id" = $3,
           "reason" = $4,
           "rules_snapshot" = $5::jsonb,
           "version" = "version" + 1,
           "updated_at" = $6
       WHERE "id" = $1
       RETURNING "version"::text`,
      [
        ga.id,
        nextState,
        reviewerIdToSet,
        reason,
        JSON.stringify(nextSnapshot),
        dbNow,
      ],
    );
    const nextVersion = Number(updated.rows[0]!.version);

    // 站内通知主办人
    await client.query(
      `INSERT INTO "notifications"
         ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
       VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
       ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
      [
        ga.owner_id,
        `giveaway.review:${ga.id}:v${nextVersion}`,
        JSON.stringify({
          title: `活动审核结果：${params.decision}`,
          excerpt: reason,
          link: `/giveaways/${ga.id}`,
          giveawayId: ga.id,
          decision: params.decision,
          state: nextState,
        }),
        dbNow,
      ],
    );
    await enqueueDomainMailJob({
      client,
      userId: ga.owner_id,
      template: params.decision === "cancel" ? "giveaway_cancelled" : "giveaway_review",
      eventKey: `mail:${params.decision === "cancel" ? "giveaway_cancelled" : "giveaway_review"}:${ga.id}:v${nextVersion}`,
      variables: { title: ga.title },
    });

    // 若取消，通知所有有效参与者
    if (params.decision === "cancel") {
      const entrantsRes = await client.query<{ user_id: string }>(
        `SELECT "user_id"::text FROM "giveaway_entries"
         WHERE "giveaway_id" = $1 AND "state" IN ('entered', 'review', 'frozen')`,
        [ga.id],
      );
      for (const row of entrantsRes.rows) {
        await client.query(
          `INSERT INTO "notifications"
             ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
           VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
           ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
          [
            row.user_id,
            `giveaway.cancelled:${ga.id}:${row.user_id}`,
            JSON.stringify({
              title: "报名的抽奖活动已取消",
              excerpt: reason,
              link: `/giveaways/${ga.id}`,
              giveawayId: ga.id,
            }),
            dbNow,
          ],
        );
        await enqueueDomainMailJob({
          client,
          userId: row.user_id,
          template: "giveaway_cancelled",
          eventKey: `mail:giveaway_cancelled:${ga.id}:${row.user_id}`,
          variables: { title: ga.title },
        });
      }
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id,
        soloOfficialPublish ? "giveaway.review.solo_official_approve" : `giveaway.review.${params.decision}`,
        `giveaway:${ga.id}`,
        reason,
        JSON.stringify({
          fromState: ga.state,
          toState: nextState,
          soloOfficialPublish,
          rulesRevision: Number(ga.rules_revision),
        }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', 0, $6)`,
      [
        `giveaway.review:${ga.id}:v${nextVersion}`,
        `giveaway.${params.decision}`,
        ga.id,
        String(nextVersion),
        JSON.stringify({
          giveawayId: ga.id,
          decision: params.decision,
          state: nextState,
          soloOfficialPublish,
        }),
        dbNow,
      ],
    );

    await client.query("COMMIT");
    return {
      id: ga.id,
      version: nextVersion,
      status: nextState,
      ...(soloOfficialPublish ? { soloOfficialPublish: true } : {}),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 后台抽奖列表（按状态、主办人、时间筛选；无批量导出个人资料、无密文或兑换码明文）。
 */
export async function listAdminGiveaways(params: {
  actor: AuthActor;
  state?: string;
  ownerId?: string;
  page?: number;
  pageSize?: number;
}) {
  await assertAuthorized(params.actor, "giveaway:review", {});
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const values: unknown[] = [];
  if (params.state) {
    values.push(params.state);
    conditions.push(`g."state" = $${values.length}`);
  }
  if (params.ownerId) {
    values.push(params.ownerId);
    conditions.push(`g."owner_id" = $${values.length}`);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "giveaways" g ${whereClause}`,
    values,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  values.push(pageSize, offset);
  const res = await db.query<{
    id: string;
    title: string;
    state: string;
    official: boolean;
    entry_mode: string;
    owner_id: string;
    owner_username: string;
    reviewer_id: string | null;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    rules_revision: string;
    version: string;
    entry_count: string;
    unit_count: string;
    open_cases: string;
    draw_state: string | null;
  }>(
    `SELECT
       g."id"::text,
       g."title",
       g."state",
       g."official",
       g."entry_mode",
       g."owner_id"::text,
       u."username" AS owner_username,
       g."reviewer_id"::text,
       g."starts_at",
       g."closes_at",
       g."draw_at",
       g."rules_revision"::text,
       g."version"::text,
       (SELECT count(*)::text FROM "giveaway_entries" ge WHERE ge."giveaway_id" = g."id" AND ge."state" IN ('entered','review','frozen','won','not_selected')) AS entry_count,
       (SELECT count(*)::text FROM "prize_units" pu WHERE pu."giveaway_id" = g."id") AS unit_count,
       (SELECT count(*)::text FROM "cases" c WHERE c."kind" IN ('giveaway','giveaway_entry') AND c."status" IN ('open','claimed','appealed') AND (c."resource_id" = g."id" OR c."resource_id" IN (SELECT ge2."id" FROM "giveaway_entries" ge2 WHERE ge2."giveaway_id" = g."id"))) AS open_cases,
       d."state" AS draw_state
     FROM "giveaways" g
     INNER JOIN "users" u ON u."id" = g."owner_id"
     LEFT JOIN "draws" d ON d."giveaway_id" = g."id"
     ${whereClause}
     ORDER BY g."created_at" DESC, g."id" DESC
     LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      title: r.title,
      state: r.state,
      official: r.official,
      entryMode: r.entry_mode,
      ownerId: r.owner_id,
      ownerUsername: r.owner_username,
      reviewerId: r.reviewer_id,
      startsAt: r.starts_at.toISOString(),
      closesAt: r.closes_at.toISOString(),
      drawAt: r.draw_at.toISOString(),
      rulesRevision: Number(r.rules_revision),
      version: Number(r.version),
      entryCount: Number(r.entry_count),
      unitCount: Number(r.unit_count),
      openCases: Number(r.open_cases),
      drawState: r.draw_state,
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 后台单场活动审核与对账详情（永不返回 sealed_code、sealed_contact 或明文兑换码）。
 */
export async function getAdminGiveawayDetail(params: {
  actor: AuthActor;
  giveawayId: string;
}) {
  await assertAuthorized(params.actor, "giveaway:review", {});
  const db = getAppPool();

  const res = await db.query<{
    id: string;
    title: string;
    description: string;
    state: string;
    reason: string | null;
    official: boolean;
    entry_mode: string;
    allow_op: boolean;
    result_visibility: string;
    owner_id: string;
    owner_username: string;
    reviewer_id: string | null;
    topic_id: string | null;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    max_entries: number;
    minimum: number;
    rules_revision: string;
    rules_snapshot: unknown;
    version: string;
  }>(
    `SELECT
       g."id"::text, g."title", g."description", g."state", g."reason",
       g."official", g."entry_mode", g."allow_op", g."result_visibility",
       g."owner_id"::text, u."username" AS owner_username,
       g."reviewer_id"::text, g."topic_id"::text,
       g."starts_at", g."closes_at", g."draw_at",
       g."max_entries", g."minimum",
       g."rules_revision"::text, g."rules_snapshot", g."version"::text
     FROM "giveaways" g
     INNER JOIN "users" u ON u."id" = g."owner_id"
     WHERE g."id" = $1`,
    [params.giveawayId],
  );
  const g = res.rows[0];
  if (!g) {
    throw new AppError("NOT_FOUND", { message: "活动不存在" });
  }

  const stock = await getGiveawayStockSummary(db, g.id);

  const drawRes = await db.query<{
    id: string;
    snapshot_id: string;
    eligible_count: number;
    state: string;
    frozen_at: Date;
    committed_at: Date | null;
    next_position: number;
  }>(
    `SELECT "id"::text, "snapshot_id"::text, "eligible_count", "state",
            "frozen_at", "committed_at", "next_position"
     FROM "draws"
     WHERE "giveaway_id" = $1`,
    [g.id],
  );

  const awardsRes = await db.query<{ status: string; cnt: string }>(
    `SELECT "status", count(*)::text AS cnt
     FROM "awards"
     WHERE "giveaway_id" = $1
     GROUP BY "status"`,
    [g.id],
  );
  const awardCounts: Record<string, number> = {};
  for (const row of awardsRes.rows) {
    awardCounts[row.status] = Number(row.cnt);
  }

  const entryStatsRes = await db.query<{ state: string; cnt: string }>(
    `SELECT "state", count(*)::text AS cnt
     FROM "giveaway_entries"
     WHERE "giveaway_id" = $1
     GROUP BY "state"`,
    [g.id],
  );
  const entryCounts: Record<string, number> = {};
  for (const row of entryStatsRes.rows) {
    entryCounts[row.state] = Number(row.cnt);
  }

  const snapRes = await db.query<{
    id: string;
    revision: string;
    status: string;
    cutoff_at: Date;
    reason: string | null;
    candidate_count: string;
  }>(
    `SELECT
       gs."id"::text, gs."revision"::text, gs."status", gs."cutoff_at", gs."reason",
       (SELECT count(*)::text FROM "giveaway_candidates" gc WHERE gc."snapshot_id" = gs."id") AS candidate_count
     FROM "giveaway_snapshots" gs
     WHERE gs."giveaway_id" = $1
     ORDER BY gs."revision" DESC`,
    [g.id],
  );

  return {
    id: g.id,
    title: g.title,
    description: g.description,
    state: g.state,
    reason: g.reason,
    official: g.official,
    entryMode: g.entry_mode,
    allowOp: g.allow_op,
    resultVisibility: g.result_visibility,
    ownerId: g.owner_id,
    ownerUsername: g.owner_username,
    reviewerId: g.reviewer_id,
    topicId: g.topic_id,
    startsAt: g.starts_at.toISOString(),
    closesAt: g.closes_at.toISOString(),
    drawAt: g.draw_at.toISOString(),
    maxEntries: g.max_entries,
    minimum: g.minimum,
    rulesRevision: Number(g.rules_revision),
    rulesSnapshot: g.rules_snapshot,
    version: Number(g.version),
    stock,
    entryCounts,
    awardCounts,
    draw: drawRes.rows[0]
      ? {
          id: drawRes.rows[0].id,
          snapshotId: drawRes.rows[0].snapshot_id,
          eligibleCount: drawRes.rows[0].eligible_count,
          state: drawRes.rows[0].state,
          frozenAt: drawRes.rows[0].frozen_at.toISOString(),
          committedAt: drawRes.rows[0].committed_at?.toISOString() ?? null,
          nextPosition: drawRes.rows[0].next_position,
        }
      : null,
    snapshots: snapRes.rows.map((s) => ({
      id: s.id,
      revision: Number(s.revision),
      status: s.status,
      cutoffAt: s.cutoff_at.toISOString(),
      reason: s.reason,
      candidateCount: Number(s.candidate_count),
    })),
  };
}
