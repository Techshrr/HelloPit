import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { buildFloorLocation } from "@/modules/community/comments";
import { maskDisplayName, maskTicket } from "@/modules/giveaways/participation";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { grantBadgeSource } from "@/modules/tasks/service";
import type { AwardDto, SecretDto } from "@/contracts/giveaways";
import {
  openFulfilmentContact,
  openFulfilmentTracking,
  openGiveawayCode,
  sealFulfilmentContact,
  sealFulfilmentTracking,
  type ShippingAddressPayload,
  type TrackingPayload,
} from "./crypto-keys";

const PURGE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
/** 总轮次上限 = 1（首轮）+ 2（最多 2 轮 7 日递补）= 3 */
export const MAX_AWARD_ROUND = 3;

/**
 * 内部辅助：检查活动下所有奖品是否已达终态（无 offered / claimed 且无待处理 stock/reserved）。
 * 全部终态时推进活动至 closed，并给无未决争议的实物履约记录设定 purge_at = dbNow + 30d。
 */
async function maybeCloseGiveawayAndSchedulePurge(
  client: PoolClient,
  giveawayId: string,
  dbNow: Date,
): Promise<boolean> {
  const openRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "prize_units"
     WHERE "giveaway_id" = $1
       AND "state" IN ('stock', 'reserved', 'claimed')`,
    [giveawayId],
  );
  if (Number(openRes.rows[0]?.cnt ?? 0) > 0) {
    return false;
  }

  await client.query(
    `UPDATE "giveaways"
     SET "state" = 'closed',
         "version" = "version" + 1,
         "updated_at" = $2
     WHERE "id" = $1
       AND "state" <> 'closed'`,
    [giveawayId, dbNow],
  );

  // 为已交付且无未决争议的实物履约设置结案 30 日后清理期限（X025）
  const purgeAt = new Date(dbNow.getTime() + PURGE_GRACE_MS);
  await client.query(
    `UPDATE "fulfilments" f
     SET "purge_at" = COALESCE(f."purge_at", $2),
         "updated_at" = $3
     FROM "awards" a
     WHERE f."award_id" = a."id"
       AND a."giveaway_id" = $1
       AND f."sealed_contact" IS NOT NULL
       AND f."status" IN ('delivered', 'closed')
       AND NOT EXISTS (
         SELECT 1 FROM "cases" c
         WHERE c."kind" IN ('giveaway', 'giveaway_entry', 'fulfilment', 'award')
           AND c."status" IN ('open', 'claimed', 'appealed')
           AND (
             (c."kind" = 'giveaway' AND c."resource_id" = $1)
             OR (c."kind" IN ('fulfilment', 'award') AND c."resource_id" = a."id")
             OR (c."kind" = 'giveaway_entry' AND c."resource_id" = a."entry_id")
           )
       )`,
    [giveawayId, purgeAt, dbNow],
  );

  return true;
}

/**
 * 内部辅助：在同一事务内（调用方已锁 giveaway 与 draw 行）尝试为一个空缺 prize_unit 从共享游标递补。
 * - 最多 2 轮递补（round 最大为 3）
 * - 自动跳过注销、封禁或已中奖的候补
 * - 若无人可补，归还库存 prize_units.state = 'returned'
 */
async function assignWaitlistReplacement(
  client: PoolClient,
  params: {
    giveawayId: string;
    giveawayTitle: string;
    ownerId: string;
    reviewerId: string | null;
    unitId: string;
    unitLabel: string;
    previousRound: number;
    dbNow: Date;
  },
): Promise<{ outcome: "reoffered" | "unclaimed"; newAwardId?: string; newRound?: number }> {
  const giveawayCfg = await getEffectiveRuntimeSection("giveaways");
  const maxAwardRound = 1 + (giveawayCfg.maxReplacementRounds ?? 2);
  if (params.previousRound >= maxAwardRound) {
    await client.query(
      `UPDATE "prize_units"
       SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [params.unitId, params.dbNow],
    );
    return { outcome: "unclaimed" };
  }

  const drawRes = await client.query<{
    id: string;
    next_position: number;
  }>(
    `SELECT "id"::text, "next_position"
     FROM "draws"
     WHERE "giveaway_id" = $1
     FOR UPDATE`,
    [params.giveawayId],
  );
  const draw = drawRes.rows[0];
  if (!draw) {
    await client.query(
      `UPDATE "prize_units"
       SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [params.unitId, params.dbNow],
    );
    return { outcome: "unclaimed" };
  }

  let cursor = draw.next_position;
  let chosen: { entry_id: string; user_id: string; position: number } | null = null;

  // 按固定随机排列顺序从共享游标向后扫描，跳过无效候补
  const candidatesRes = await client.query<{
    entry_id: string;
    position: number;
    user_id: string;
    user_status: string;
    already_awarded: boolean;
  }>(
    `SELECT
       do1."entry_id"::text,
       do1."position",
       ge."user_id"::text,
       u."status" AS user_status,
       EXISTS (
         SELECT 1 FROM "awards" a
         WHERE a."giveaway_id" = $1 AND a."entry_id" = do1."entry_id"
       ) AS already_awarded
     FROM "draw_order" do1
     INNER JOIN "giveaway_entries" ge ON ge."id" = do1."entry_id"
     INNER JOIN "users" u ON u."id" = ge."user_id"
     WHERE do1."giveaway_id" = $1
       AND do1."position" >= $2
     ORDER BY do1."position" ASC`,
    [params.giveawayId, cursor],
  );

  for (const row of candidatesRes.rows) {
    cursor = row.position + 1;
    if (row.already_awarded) continue;
    if (row.user_id === params.ownerId || row.user_id === params.reviewerId) continue;
    if (row.user_status === "banned" || row.user_status === "closing" || row.user_status === "erased") {
      continue;
    }
    chosen = { entry_id: row.entry_id, user_id: row.user_id, position: row.position };
    break;
  }

  // 更新共享候补游标（保证多奖同时空缺绝不复用同一候补，X023）
  await client.query(
    `UPDATE "draws"
     SET "next_position" = $2, "version" = "version" + 1, "updated_at" = $3
     WHERE "id" = $1`,
    [draw.id, cursor, params.dbNow],
  );

  if (!chosen) {
    await client.query(
      `UPDATE "prize_units"
       SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [params.unitId, params.dbNow],
    );
    return { outcome: "unclaimed" };
  }

  const newRound = params.previousRound + 1;
  const claimWindowMs = (giveawayCfg.claimDays ?? 7) * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(params.dbNow.getTime() + claimWindowMs);

  const awardIns = await client.query<{ id: string }>(
    `INSERT INTO "awards"
       ("giveaway_id", "unit_id", "entry_id", "round", "status", "expires_at",
        "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, 'offered', $5, $6, $6)
     RETURNING "id"::text`,
    [params.giveawayId, params.unitId, chosen.entry_id, newRound, expiresAt, params.dbNow],
  );
  const newAwardId = awardIns.rows[0]!.id;

  await client.query(
    `UPDATE "prize_units"
     SET "state" = 'reserved', "version" = "version" + 1, "updated_at" = $2
     WHERE "id" = $1`,
    [params.unitId, params.dbNow],
  );

  await client.query(
    `UPDATE "giveaway_entries"
     SET "state" = 'won', "version" = "version" + 1, "updated_at" = $2
     WHERE "id" = $1`,
    [chosen.entry_id, params.dbNow],
  );

  await client.query(
    `INSERT INTO "notifications"
       ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
     VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
     ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
    [
      chosen.user_id,
      `giveaway.award_waitlist_offered:${newAwardId}`,
      JSON.stringify({
        title: "恭喜候补递补中奖！",
        excerpt: `您在「${params.giveawayTitle}」递补获得「${params.unitLabel}」（第 ${newRound} 轮），请于 7 日内领取。`,
        link: `/me/giveaways/${params.giveawayId}/claim`,
        giveawayId: params.giveawayId,
        awardId: newAwardId,
        round: newRound,
      }),
      params.dbNow,
    ],
  );

  return { outcome: "reoffered", newAwardId, newRound };
}

/**
 * 领奖（POST /api/awards/[id]/claim，X022）：
 * - 强制本人 + 近期认证（recentlyElevated）
 * - 锁序严格：giveaway → prize_unit → award → user
 * - 严格按 dbNow < expires_at 判定（到期瞬间领奖失败返回 409 AWARD_EXPIRED，由递补胜出）
 * - 徽章调用 grantBadgeSource 幂等授予并直达 delivered
 * - 实物奖品必填收件地址，AAD fulfilment:${awardId} 加密存 sealed_contact
 */
export async function claimAward(params: {
  actor: AuthActor;
  awardId: string;
  address?: ShippingAddressPayload;
  requestId: string;
  now?: Date;
}): Promise<AwardDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "领取奖品需要完成近期身份再认证",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 预读 giveaway_id 与 unit_id 严格遵循锁序：giveaway → prize_unit → award → user
    const metaRes = await client.query<{ giveaway_id: string; unit_id: string }>(
      `SELECT "giveaway_id"::text, "unit_id"::text FROM "awards" WHERE "id" = $1`,
      [params.awardId],
    );
    const meta = metaRes.rows[0];
    if (!meta) {
      throw new AppError("NOT_FOUND", { message: "未找到该获奖记录" });
    }

    await client.query(`SELECT "id" FROM "giveaways" WHERE "id" = $1 FOR UPDATE`, [
      meta.giveaway_id,
    ]);

    const unitRes = await client.query<{
      id: string;
      kind: string;
      label: string;
      badge_id: string | null;
      state: string;
    }>(
      `SELECT "id"::text, "kind", "label", "badge_id"::text, "state"
       FROM "prize_units"
       WHERE "id" = $1
       FOR UPDATE`,
      [meta.unit_id],
    );
    const unit = unitRes.rows[0]!;

    const awardRes = await client.query<{
      id: string;
      giveaway_id: string;
      unit_id: string;
      entry_id: string;
      round: number;
      status: string;
      expires_at: Date;
    }>(
      `SELECT "id"::text, "giveaway_id"::text, "unit_id"::text, "entry_id"::text,
              "round", "status", "expires_at"
       FROM "awards"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.awardId],
    );
    const award = awardRes.rows[0]!;

    const entryRes = await client.query<{ user_id: string }>(
      `SELECT "user_id"::text FROM "giveaway_entries" WHERE "id" = $1`,
      [award.entry_id],
    );
    const ownerUserId = entryRes.rows[0]?.user_id;
    if (!ownerUserId || ownerUserId !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到该获奖记录" });
    }

    // 锁用户行
    const userRes = await client.query<{ status: string }>(
      `SELECT "status" FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [ownerUserId],
    );
    if (!userRes.rows[0] || userRes.rows[0].status === "erased" || userRes.rows[0].status === "closing") {
      throw new AppError("UNAUTHORIZED", { message: "账号状态不支持领取奖品" });
    }

    // 已领取或已交付：幂等返回
    if (award.status === "claimed" || award.status === "delivered") {
      await client.query("COMMIT");
      return {
        id: award.id,
        status: award.status,
        round: award.round,
        label: unit.label,
        expiresAt: award.expires_at.toISOString(),
      };
    }

    if (award.status !== "offered") {
      throw new AppError("AWARD_EXPIRED", {
        message: "该奖品已拒领或已过期，不可再领取",
        details: { status: award.status },
      });
    }

    // 严格按 dbNow < expires_at 判定（恰好到期由递补胜出，X022）
    if (dbNow.getTime() >= award.expires_at.getTime()) {
      throw new AppError("AWARD_EXPIRED", {
        message: "奖品领取期限已到，名额将按顺序递补",
      });
    }

    let nextAwardStatus: "claimed" | "delivered" = "claimed";
    let nextUnitState: "claimed" | "delivered" = "claimed";
    let deliveredAt: Date | null = null;

    if (unit.kind === "physical") {
      if (!params.address) {
        throw new AppError("VALIDATION_ERROR", {
          message: "实物奖品领取必须填写收件地址与联系电话",
        });
      }
      const sealedContact = sealFulfilmentContact(award.id, params.address);
      await client.query(
        `INSERT INTO "fulfilments"
           ("award_id", "sealed_contact", "sealed_tracking", "handled_by", "purge_at", "status", "created_at", "updated_at")
         VALUES ($1, $2, NULL, NULL, NULL, 'pending_shipment', $3, $3)
         ON CONFLICT ("award_id") DO UPDATE SET
           "sealed_contact" = EXCLUDED."sealed_contact",
           "status" = 'pending_shipment',
           "updated_at" = EXCLUDED."updated_at"`,
        [award.id, sealedContact, dbNow],
      );
    } else if (unit.kind === "badge") {
      if (!unit.badge_id) {
        throw new AppError("INTERNAL_ERROR", { message: "徽章奖品缺少关联 badgeId" });
      }
      await grantBadgeSource(client, {
        userId: ownerUserId,
        badgeId: unit.badge_id,
        sourceKey: `giveaway:${award.giveaway_id}:award:${award.id}`,
        reason: `抽奖中奖获得「${unit.label}」`,
        now: dbNow,
      });
      nextAwardStatus = "delivered";
      nextUnitState = "delivered";
      deliveredAt = dbNow;
    }

    await client.query(
      `UPDATE "awards"
       SET "status" = $2,
           "claimed_at" = $3,
           "delivered_at" = $4,
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "id" = $1`,
      [award.id, nextAwardStatus, dbNow, deliveredAt],
    );

    await client.query(
      `UPDATE "prize_units"
       SET "state" = $2, "version" = "version" + 1, "updated_at" = $3
       WHERE "id" = $1`,
      [unit.id, nextUnitState, dbNow],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'award.claim', $2, '用户领取抽奖奖品', $3::jsonb, $4, 'ok')`,
      [
        ownerUserId,
        `award:${award.id}`,
        JSON.stringify({
          giveawayId: award.giveaway_id,
          unitId: unit.id,
          kind: unit.kind,
          status: nextAwardStatus,
          round: award.round,
        }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'award.claimed', $2, 1, $3::jsonb, 'pending', 0, $4)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `award.claimed:${award.id}`,
        award.id,
        JSON.stringify({ giveawayId: award.giveaway_id, awardId: award.id, kind: unit.kind }),
        dbNow,
      ],
    );

    await maybeCloseGiveawayAndSchedulePurge(client, award.giveaway_id, dbNow);
    await client.query("COMMIT");

    return {
      id: award.id,
      status: nextAwardStatus,
      round: award.round,
      label: unit.label,
      expiresAt: award.expires_at.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 主动拒领（POST /api/awards/[id]/decline）：
 * - 锁序：giveaway → draw → prize_unit → award → user
 * - 标记 declined 并立即从共享游标尝试候补递补
 */
export async function declineAward(params: {
  actor: AuthActor;
  awardId: string;
  confirm: true;
  requestId: string;
  now?: Date;
}): Promise<AwardDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "放弃奖品需要完成近期身份再认证",
    });
  }
  if (!params.confirm) {
    throw new AppError("VALIDATION_ERROR", {
      message: "请明确确认放弃该奖品",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    const metaRes = await client.query<{ giveaway_id: string; unit_id: string }>(
      `SELECT "giveaway_id"::text, "unit_id"::text FROM "awards" WHERE "id" = $1`,
      [params.awardId],
    );
    const meta = metaRes.rows[0];
    if (!meta) {
      throw new AppError("NOT_FOUND", { message: "未找到该获奖记录" });
    }

    const gaRes = await client.query<{
      id: string;
      title: string;
      owner_id: string;
      reviewer_id: string | null;
    }>(
      `SELECT "id"::text, "title", "owner_id"::text, "reviewer_id"::text
       FROM "giveaways" WHERE "id" = $1 FOR UPDATE`,
      [meta.giveaway_id],
    );
    const ga = gaRes.rows[0]!;

    const unitRes = await client.query<{ id: string; label: string }>(
      `SELECT "id"::text, "label" FROM "prize_units" WHERE "id" = $1 FOR UPDATE`,
      [meta.unit_id],
    );
    const unit = unitRes.rows[0]!;

    const awardRes = await client.query<{
      id: string;
      entry_id: string;
      round: number;
      status: string;
      expires_at: Date;
    }>(
      `SELECT "id"::text, "entry_id"::text, "round", "status", "expires_at"
       FROM "awards" WHERE "id" = $1 FOR UPDATE`,
      [params.awardId],
    );
    const award = awardRes.rows[0]!;

    const entryRes = await client.query<{ user_id: string }>(
      `SELECT "user_id"::text FROM "giveaway_entries" WHERE "id" = $1`,
      [award.entry_id],
    );
    const ownerUserId = entryRes.rows[0]?.user_id;
    if (!ownerUserId || ownerUserId !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到该获奖记录" });
    }

    await client.query(`SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE`, [ownerUserId]);

    if (award.status !== "offered") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅待领取状态的奖品可主动放弃",
        details: { status: award.status },
      });
    }

    await client.query(
      `UPDATE "awards"
       SET "status" = 'declined', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [award.id, dbNow],
    );

    await assignWaitlistReplacement(client, {
      giveawayId: ga.id,
      giveawayTitle: ga.title,
      ownerId: ga.owner_id,
      reviewerId: ga.reviewer_id,
      unitId: unit.id,
      unitLabel: unit.label,
      previousRound: award.round,
      dbNow,
    });

    await maybeCloseGiveawayAndSchedulePurge(client, ga.id, dbNow);

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'award.decline', $2, '用户主动放弃奖品并触发递补', $3::jsonb, $4, 'ok')`,
      [
        ownerUserId,
        `award:${award.id}`,
        JSON.stringify({ giveawayId: ga.id, unitId: unit.id, round: award.round }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      id: award.id,
      status: "declined",
      round: award.round,
      label: unit.label,
      expiresAt: award.expires_at.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 查看数字兑换码明文（POST /api/awards/[id]/reveal，X024）：
 * - 须本人 + 近期认证
 * - 他人访问拒绝 404（防枚举归属）
 * - 重复查看返回同一码，日志与审计零明文
 */
export async function revealAwardCode(params: {
  actor: AuthActor;
  awardId: string;
  requestId: string;
}): Promise<SecretDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "查看数字兑换码需要完成近期身份再认证",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const res = await client.query<{
      award_id: string;
      giveaway_id: string;
      status: string;
      user_id: string;
      kind: string;
      sealed_code: string | null;
    }>(
      `SELECT
         a."id"::text AS award_id,
         a."giveaway_id"::text,
         a."status",
         ge."user_id"::text,
         pu."kind",
         pu."sealed_code"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
       WHERE a."id" = $1`,
      [params.awardId],
    );
    const row = res.rows[0];
    if (!row || row.user_id !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的兑换码奖品" });
    }
    if (row.kind !== "code") {
      throw new AppError("VALIDATION_ERROR", { message: "该奖品不是数字兑换码类型" });
    }
    if (row.status !== "claimed" && row.status !== "delivered") {
      throw new AppError("TASK_NOT_READY", {
        message: "请先确认领取奖品后再查看兑换码",
      });
    }
    if (!row.sealed_code) {
      throw new AppError("INTERNAL_ERROR", { message: "兑换码密文缺失，请联系管理员处理" });
    }

    const code = openGiveawayCode(row.giveaway_id, row.sealed_code);

    // 审计零明文
    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'award.code.reveal', $2, '本人通过受保护接口查看数字兑换码', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `award:${row.award_id}`,
        JSON.stringify({ giveawayId: row.giveaway_id, revealed: true }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return { code };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 扫描并推进到期奖项的候补递补（X022 / X023）：
 * - 按 giveaway_id 分组，锁序 giveaway → draw → prize_unit → award
 * - 严格按 prize_units.ordinal ASC 处理，多奖同时空缺共用同一 draws.next_position 游标
 * - 仅 1 名候补时最多补 1 份，其余置 returned(unclaimed)
 * - 最多 2 轮递补（round <= 3）
 */
export async function advanceExpiredAwardsAndWaitlist(params: {
  giveawayId?: string;
  now?: Date;
} = {}): Promise<{ expiredCount: number; reofferedCount: number; unclaimedCount: number }> {
  const pool = getAppPool();
  const clockRes = await pool.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  // 找出包含已到期 offered 奖项的活动 ID
  const gaQuery = params.giveawayId
    ? await pool.query<{ giveaway_id: string }>(
        `SELECT DISTINCT "giveaway_id"::text
         FROM "awards"
         WHERE "giveaway_id" = $1 AND "status" = 'offered' AND "expires_at" <= $2`,
        [params.giveawayId, dbNow],
      )
    : await pool.query<{ giveaway_id: string }>(
        `SELECT DISTINCT "giveaway_id"::text
         FROM "awards"
         WHERE "status" = 'offered' AND "expires_at" <= $1`,
        [dbNow],
      );

  let expiredCount = 0;
  let reofferedCount = 0;
  let unclaimedCount = 0;

  for (const row of gaQuery.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const gaRes = await client.query<{
        id: string;
        title: string;
        owner_id: string;
        reviewer_id: string | null;
      }>(
        `SELECT "id"::text, "title", "owner_id"::text, "reviewer_id"::text
         FROM "giveaways" WHERE "id" = $1 FOR UPDATE`,
        [row.giveaway_id],
      );
      const ga = gaRes.rows[0];
      if (!ga) {
        await client.query("COMMIT");
        continue;
      }

      // 锁到期奖项及其 prize_unit，按 ordinal ASC 依次递补（共享 next_position 游标）
      const expiredRes = await client.query<{
        award_id: string;
        unit_id: string;
        unit_label: string;
        ordinal: number;
        round: number;
      }>(
        `SELECT
           a."id"::text AS award_id,
           pu."id"::text AS unit_id,
           pu."label" AS unit_label,
           pu."ordinal",
           a."round"
         FROM "awards" a
         INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
         WHERE a."giveaway_id" = $1
           AND a."status" = 'offered'
           AND a."expires_at" <= $2
         ORDER BY pu."ordinal" ASC, a."id" ASC
         FOR UPDATE OF pu, a`,
        [ga.id, dbNow],
      );

      for (const exp of expiredRes.rows) {
        // 先将到期 offered 标记为 expired（释放 awards_unit_active_uq 约束）
        const upd = await client.query(
          `UPDATE "awards"
           SET "status" = 'expired', "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = $1 AND "status" = 'offered'`,
          [exp.award_id, dbNow],
        );
        if ((upd.rowCount ?? 0) === 0) continue;
        expiredCount += 1;

        const replaced = await assignWaitlistReplacement(client, {
          giveawayId: ga.id,
          giveawayTitle: ga.title,
          ownerId: ga.owner_id,
          reviewerId: ga.reviewer_id,
          unitId: exp.unit_id,
          unitLabel: exp.unit_label,
          previousRound: exp.round,
          dbNow,
        });
        if (replaced.outcome === "reoffered") {
          reofferedCount += 1;
        } else {
          unclaimedCount += 1;
        }
      }

      await maybeCloseGiveawayAndSchedulePurge(client, ga.id, dbNow);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  return { expiredCount, reofferedCount, unclaimedCount };
}

/**
 * 履约管理员（仅 owner + 近期二步）按需查看实物收件地址并写审计（POST /api/admin/awards/[id]/address）。
 */
export async function viewAwardShippingAddress(params: {
  actor: AuthActor;
  awardId: string;
  reason: string;
  requestId: string;
}): Promise<{ awardId: string; address: ShippingAddressPayload; status: string }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "查看收件地址须完成近期二步认证",
    });
  }
  await assertAuthorized(params.actor, "site:upgrade", {});

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const res = await client.query<{
      award_id: string;
      status: string;
      sealed_contact: string | null;
      fulfilment_status: string;
    }>(
      `SELECT a."id"::text AS award_id, a."status",
              f."sealed_contact", f."status" AS fulfilment_status
       FROM "awards" a
       INNER JOIN "fulfilments" f ON f."award_id" = a."id"
       WHERE a."id" = $1`,
      [params.awardId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的实物履约记录" });
    }
    if (!row.sealed_contact) {
      throw new AppError("NOT_FOUND", { message: "收件资料已按隐私策略清理或尚未提交" });
    }

    const address = openFulfilmentContact(row.award_id, row.sealed_contact);

    // 审计日志严禁写入明文地址与电话
    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'award.address.view', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id,
        `award:${row.award_id}`,
        params.reason.trim(),
        JSON.stringify({ viewed: true }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      awardId: row.award_id,
      address,
      status: row.fulfilment_status,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 履约管理员（仅 owner + 近期二步）记录发货承运商与单号（POST /api/admin/awards/[id]/deliver）。
 */
export async function deliverAward(params: {
  actor: AuthActor;
  awardId: string;
  payload: TrackingPayload;
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<AwardDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "登记发货须完成近期二步认证",
    });
  }
  await assertAuthorized(params.actor, "site:upgrade", {}, { now: params.now });

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    const metaRes = await client.query<{ giveaway_id: string; unit_id: string }>(
      `SELECT "giveaway_id"::text, "unit_id"::text FROM "awards" WHERE "id" = $1`,
      [params.awardId],
    );
    const meta = metaRes.rows[0];
    if (!meta) {
      throw new AppError("NOT_FOUND", { message: "未找到获奖记录" });
    }

    const gaLockRes = await client.query<{ title: string }>(
      `SELECT "title" FROM "giveaways" WHERE "id" = $1 FOR UPDATE`,
      [meta.giveaway_id],
    );
    const giveawayTitle = gaLockRes.rows[0]?.title ?? "抽奖活动";

    const unitRes = await client.query<{ id: string; kind: string; label: string }>(
      `SELECT "id"::text, "kind", "label" FROM "prize_units" WHERE "id" = $1 FOR UPDATE`,
      [meta.unit_id],
    );
    const unit = unitRes.rows[0]!;

    const awardRes = await client.query<{
      id: string;
      entry_id: string;
      round: number;
      status: string;
      expires_at: Date;
    }>(
      `SELECT "id"::text, "entry_id"::text, "round", "status", "expires_at"
       FROM "awards" WHERE "id" = $1 FOR UPDATE`,
      [params.awardId],
    );
    const award = awardRes.rows[0]!;
    if (award.status !== "claimed") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅已领取待履约（claimed）的奖品可登记交付",
        details: { status: award.status },
      });
    }

    const sealedTracking = sealFulfilmentTracking(award.id, params.payload);
    await client.query(
      `INSERT INTO "fulfilments"
         ("award_id", "sealed_contact", "sealed_tracking", "handled_by", "purge_at", "status", "created_at", "updated_at")
       VALUES ($1, NULL, $2, $3, NULL, 'delivered', $4, $4)
       ON CONFLICT ("award_id") DO UPDATE SET
         "sealed_tracking" = EXCLUDED."sealed_tracking",
         "handled_by" = EXCLUDED."handled_by",
         "status" = 'delivered',
         "updated_at" = EXCLUDED."updated_at"`,
      [award.id, sealedTracking, params.actor.id, dbNow],
    );

    await client.query(
      `UPDATE "awards"
       SET "status" = 'delivered',
           "delivered_at" = $2,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [award.id, dbNow],
    );

    await client.query(
      `UPDATE "prize_units"
       SET "state" = 'delivered', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [unit.id, dbNow],
    );

    const entryRes = await client.query<{ user_id: string }>(
      `SELECT "user_id"::text FROM "giveaway_entries" WHERE "id" = $1`,
      [award.entry_id],
    );
    if (entryRes.rows[0]) {
      await client.query(
        `INSERT INTO "notifications"
           ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
         VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
         ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
        [
          entryRes.rows[0].user_id,
          `award.delivered:${award.id}`,
          JSON.stringify({
            title: "奖品已发出",
            excerpt: `您的「${unit.label}」已交付，请登录个人领奖页查看物流单号。`,
            link: `/me/giveaways/${meta.giveaway_id}/claim`,
            giveawayId: meta.giveaway_id,
            awardId: award.id,
          }),
          dbNow,
        ],
      );
      await enqueueDomainMailJob({
        client,
        userId: entryRes.rows[0].user_id,
        template: "award_delivery",
        eventKey: `mail:award_delivery:${award.id}`,
        variables: { title: giveawayTitle },
      });
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'award.deliver', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id,
        `award:${award.id}`,
        params.reason.trim(),
        JSON.stringify({ carrier: params.payload.carrier, delivered: true }),
        params.requestId,
      ],
    );

    await maybeCloseGiveawayAndSchedulePurge(client, meta.giveaway_id, dbNow);
    await client.query("COMMIT");

    return {
      id: award.id,
      status: "delivered",
      round: award.round,
      label: unit.label,
      expiresAt: award.expires_at.toISOString(),
      carrier: params.payload.carrier,
      trackingNumber: params.payload.tracking,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 清理结案且无未决争议满 30 日的实物收件资料（X025）。
 */
export async function purgeExpiredFulfilmentContacts(params: {
  now?: Date;
} = {}): Promise<{ purgedCount: number }> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 仅清理活动已 closed、purge_at 已到且不存在未决争议案件的收件资料
    const purgeRes = await client.query<{ id: string; award_id: string }>(
      `UPDATE "fulfilments" f
       SET "sealed_contact" = NULL,
           "status" = 'purged',
           "version" = f."version" + 1,
           "updated_at" = $1
       FROM "awards" a
       INNER JOIN "giveaways" g ON g."id" = a."giveaway_id"
       WHERE f."award_id" = a."id"
         AND f."sealed_contact" IS NOT NULL
         AND g."state" = 'closed'
         AND f."purge_at" IS NOT NULL
         AND f."purge_at" <= $1
         AND NOT EXISTS (
           SELECT 1 FROM "cases" c
           WHERE c."kind" IN ('giveaway', 'giveaway_entry', 'fulfilment', 'award')
             AND c."status" IN ('open', 'claimed', 'appealed')
             AND (
               (c."kind" = 'giveaway' AND c."resource_id" = g."id")
               OR (c."kind" IN ('fulfilment', 'award') AND c."resource_id" = a."id")
               OR (c."kind" = 'giveaway_entry' AND c."resource_id" = a."entry_id")
             )
         )
       RETURNING f."id"::text, f."award_id"::text`,
      [dbNow],
    );

    for (const row of purgeRes.rows) {
      await client.query(
        `INSERT INTO "audit"
           ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES (NULL, 'fulfilment.contact.purge', $1, '结案无争议满 30 日自动清理收件资料', $2::jsonb, $3, 'ok')`,
        [
          `award:${row.award_id}`,
          JSON.stringify({ fulfilmentId: row.id, purged: true }),
          `sys_purge_${row.id}`,
        ],
      );
    }

    await client.query("COMMIT");
    return { purgedCount: purgeRes.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 本人视角活动详情（GET /api/account/giveaways/[id] & /me/giveaways/[id]/claim RSC）：
 * - 返回本人私有票号、中奖奖品、领奖期限、物流单号（解密仅本人）
 * - 永不返回 sealed_code、sealed_contact 或他人信息
 */
export async function getAccountGiveawayDetail(params: {
  actor: AuthActor;
  giveawayId: string;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const db = getAppPool();

  const gaRes = await db.query<{
    id: string;
    title: string;
    state: string;
    official: boolean;
    entry_mode: string;
    topic_id: string | null;
    starts_at: Date;
    closes_at: Date;
    draw_at: Date;
    rules_revision: string;
  }>(
    `SELECT "id"::text, "title", "state", "official", "entry_mode", "topic_id"::text,
            "starts_at", "closes_at", "draw_at", "rules_revision"::text
     FROM "giveaways"
     WHERE "id" = $1`,
    [params.giveawayId],
  );
  const ga = gaRes.rows[0];
  if (!ga) {
    throw new AppError("NOT_FOUND", { message: "活动不存在" });
  }

  const entryRes = await db.query<{
    id: string;
    ticket: string;
    state: string;
    eligible: boolean;
    reason: string | null;
    entered_at: Date;
    floor: string | null;
  }>(
    `SELECT ge."id"::text, ge."ticket", ge."state", ge."eligible", ge."reason",
            ge."entered_at", c."floor"::text
     FROM "giveaway_entries" ge
     LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
     WHERE ge."giveaway_id" = $1 AND ge."user_id" = $2`,
    [ga.id, params.actor.id],
  );
  const entry = entryRes.rows[0] ?? null;

  let award: {
    id: string;
    status: string;
    round: number;
    kind: string;
    label: string;
    expiresAt: string;
    claimedAt: string | null;
    deliveredAt: string | null;
    hasAddressSubmitted: boolean;
    carrier: string | null;
    trackingNumber: string | null;
  } | null = null;

  if (entry) {
    const aRes = await db.query<{
      id: string;
      status: string;
      round: number;
      kind: string;
      label: string;
      expires_at: Date;
      claimed_at: Date | null;
      delivered_at: Date | null;
      has_contact: boolean;
      sealed_tracking: string | null;
    }>(
      `SELECT
         a."id"::text, a."status", a."round", pu."kind", pu."label",
         a."expires_at", a."claimed_at", a."delivered_at",
         (f."sealed_contact" IS NOT NULL) AS has_contact,
         f."sealed_tracking"
       FROM "awards" a
       INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
       LEFT JOIN "fulfilments" f ON f."award_id" = a."id"
       WHERE a."giveaway_id" = $1 AND a."entry_id" = $2
       ORDER BY a."round" DESC
       LIMIT 1`,
      [ga.id, entry.id],
    );
    const a = aRes.rows[0];
    if (a) {
      let carrier: string | null = null;
      let trackingNumber: string | null = null;
      if (a.sealed_tracking) {
        try {
          const decoded = openFulfilmentTracking(a.id, a.sealed_tracking);
          carrier = decoded.carrier;
          trackingNumber = decoded.tracking;
        } catch {
          // 解密异常时不泄漏内部信息
        }
      }
      award = {
        id: a.id,
        status: a.status,
        round: a.round,
        kind: a.kind,
        label: a.label,
        expiresAt: a.expires_at.toISOString(),
        claimedAt: a.claimed_at?.toISOString() ?? null,
        deliveredAt: a.delivered_at?.toISOString() ?? null,
        hasAddressSubmitted: Boolean(a.has_contact),
        carrier,
        trackingNumber,
      };
    }
  }

  return {
    giveaway: {
      id: ga.id,
      title: ga.title,
      state: ga.state,
      official: ga.official,
      entryMode: ga.entry_mode,
      topicId: ga.topic_id,
      startsAt: ga.starts_at.toISOString(),
      closesAt: ga.closes_at.toISOString(),
      drawAt: ga.draw_at.toISOString(),
      rulesRevision: Number(ga.rules_revision),
    },
    entry: entry
      ? {
          id: entry.id,
          ticket: entry.ticket,
          ticketTail: entry.ticket.slice(-4),
          state: entry.state,
          eligible: entry.eligible,
          reason: entry.reason,
          enteredAt: entry.entered_at.toISOString(),
          sourceFloor: entry.floor ? Number(entry.floor) : null,
          sourceUrl:
            entry.floor && ga.topic_id ? buildFloorLocation(ga.topic_id, Number(entry.floor)) : null,
        }
      : null,
    award,
  };
}

/**
 * 公开分页开奖结果（GET /api/giveaways/[id]/results）：
 * - 遵守 result_visibility：默认 masked 不泄漏楼号与原楼链接
 * - public_floor 仅当主题与原楼均公开且作者未注销时返回楼号链接，否则显示“原回复不可用”
 * - 永不返回 sealed_code / 明文 / 完整票号
 */
export async function getPublicGiveawayResultsPaged(params: {
  giveawayId: string;
  page?: number;
  pageSize?: number;
}) {
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const gaRes = await db.query<{
    id: string;
    topic_id: string | null;
    topic_status: string | null;
    result_visibility: "masked" | "public_floor";
  }>(
    `SELECT g."id"::text, g."topic_id"::text, t."status" AS topic_status, g."result_visibility"
     FROM "giveaways" g
     LEFT JOIN "topics" t ON t."id" = g."topic_id"
     WHERE g."id" = $1`,
    [params.giveawayId],
  );
  const ga = gaRes.rows[0];
  if (!ga) {
    throw new AppError("NOT_FOUND", { message: "活动不存在" });
  }

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "awards" WHERE "giveaway_id" = $1`,
    [ga.id],
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const allowFloor =
    ga.result_visibility === "public_floor" && (!ga.topic_id || ga.topic_status === "published");

  const res = await db.query<{
    ticket: string;
    display_name: string;
    user_status: string;
    label: string;
    round: number;
    status: string;
    floor: string | null;
    comment_status: string | null;
    committed_at: Date | null;
  }>(
    `SELECT
       ge."ticket",
       u."display_name",
       u."status" AS user_status,
       pu."label",
       a."round",
       a."status",
       c."floor"::text,
       c."status" AS comment_status,
       d."committed_at"
     FROM "awards" a
     INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
     INNER JOIN "users" u ON u."id" = ge."user_id"
     INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
     LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
     LEFT JOIN "draws" d ON d."giveaway_id" = a."giveaway_id"
     WHERE a."giveaway_id" = $1
     ORDER BY pu."ordinal" ASC, a."round" ASC
     LIMIT $2 OFFSET $3`,
    [ga.id, pageSize, offset],
  );

  const items = res.rows.map((r) => {
    const floorVisible =
      allowFloor &&
      r.floor !== null &&
      r.comment_status === "published" &&
      r.user_status !== "erased" &&
      r.user_status !== "closing";
    const floorUnavailable = ga.result_visibility === "public_floor" && !floorVisible;
    return {
      maskedTicket: maskTicket(r.ticket),
      maskedName: floorUnavailable ? "原回复不可用" : maskDisplayName(r.display_name),
      label: r.label,
      round: r.round,
      status: r.status,
      ...(floorVisible && r.floor && ga.topic_id
        ? {
            floor: Number(r.floor),
            sourceUrl: buildFloorLocation(ga.topic_id, Number(r.floor)),
          }
        : {}),
      ...(floorUnavailable ? { floorNote: "原回复不可用" } : {}),
      ...(r.committed_at ? { drawnAt: r.committed_at.toISOString() } : {}),
    };
  });

  return {
    items,
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}
