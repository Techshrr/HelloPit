import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { detectGiveawayReviewBlockers } from "./snapshot";

const CLAIM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 无偏无放回 Fisher–Yates 洗牌（docs/18）：
 * 严格使用 Node crypto.randomInt(0, i + 1)，禁止 Math.random 或取余。
 */
export function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

export interface DrawExecutionResult {
  giveawayId: string;
  drawId: string;
  snapshotId: string;
  state: "committed" | "insufficient";
  eligibleCount: number;
  awardedCount: number;
  returnedUnitCount: number;
  nextPosition: number;
  alreadyCommitted: boolean;
  committedAt: string;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

/**
 * 单串行事务执行无偏随机开奖（M5-12，X019 / X020 / X021 / R031 / R032）：
 * - 以 giveaway_id 为唯一键锁活动行 + draws 唯一约束
 * - 双 worker 并发启动仅提交一批结果，另一方读取已提交结果返回 alreadyCommitted: true
 * - 中断重启仅读已提交排列，绝不重抽
 * - rejectIfCommitted=true 时对已提交开奖返回 409 DRAW_ALREADY_COMMITTED
 * - 人数 < minimum 流标、释放库存、写无中奖通知（X020）
 * - 人数 < 奖品总数 且 >= minimum 按奖序发完并返还余量（X019）
 */
export async function executeGiveawayDraw(params: {
  giveawayId: string;
  requestId?: string;
  rejectIfCommitted?: boolean;
  now?: Date;
}): Promise<DrawExecutionResult> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 锁活动行（串行化同场开奖）
    const gaRes = await client.query<{
      id: string;
      title: string;
      owner_id: string;
      reviewer_id: string | null;
      topic_id: string | null;
      state: string;
      minimum: number;
      closes_at: Date;
      draw_at: Date;
      rules_revision: string;
    }>(
      `SELECT "id"::text, "title", "owner_id"::text, "reviewer_id"::text,
              "topic_id"::text, "state", "minimum", "closes_at", "draw_at",
              "rules_revision"::text
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }

    // 幂等读已提交开奖（绝不重抽，X021）
    const existingDrawRes = await client.query<{
      id: string;
      snapshot_id: string;
      eligible_count: number;
      state: string;
      committed_at: Date | null;
      next_position: number;
    }>(
      `SELECT "id"::text, "snapshot_id"::text, "eligible_count", "state",
              "committed_at", "next_position"
       FROM "draws"
       WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    const existingDraw = existingDrawRes.rows[0];
    if (existingDraw && (existingDraw.state === "committed" || existingDraw.state === "insufficient")) {
      if (params.rejectIfCommitted) {
        throw new AppError("DRAW_ALREADY_COMMITTED", {
          message: "该活动已完成开奖，绝不可重排或重新抽取",
        });
      }
      const countsRes = await client.query<{ awarded: string; returned: string }>(
        `SELECT
           (SELECT count(*)::text FROM "awards" WHERE "giveaway_id" = $1 AND "round" = 1) AS awarded,
           (SELECT count(*)::text FROM "prize_units" WHERE "giveaway_id" = $1 AND "state" = 'returned') AS returned`,
        [ga.id],
      );
      await client.query("COMMIT");
      return {
        giveawayId: ga.id,
        drawId: existingDraw.id,
        snapshotId: existingDraw.snapshot_id,
        state: existingDraw.state as "committed" | "insufficient",
        eligibleCount: existingDraw.eligible_count,
        awardedCount: Number(countsRes.rows[0]?.awarded ?? 0),
        returnedUnitCount: Number(countsRes.rows[0]?.returned ?? 0),
        nextPosition: existingDraw.next_position,
        alreadyCommitted: true,
        committedAt: (existingDraw.committed_at ?? dbNow).toISOString(),
      };
    }

    if (ga.state !== "frozen") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅已冻结（frozen）且无待审争议的活动可执行开奖",
        details: { state: ga.state },
      });
    }

    // 复核是否存在阻断性争议/临时折叠/待审修订（R031）
    const blockers = await detectGiveawayReviewBlockers(client, ga.id, ga.topic_id, ga.closes_at);
    if (
      blockers.topicBlocked ||
      blockers.openCaseCount > 0 ||
      blockers.collapsedEntryIds.length > 0 ||
      blockers.pendingRevisionEntryIds.length > 0
    ) {
      await client.query(
        `UPDATE "giveaways"
         SET "state" = 'paused',
             "reason" = $2,
             "version" = "version" + 1,
             "updated_at" = $3
         WHERE "id" = $1`,
        [ga.id, `开奖前复核发现待决事项，已暂停：${blockers.reasons.join("；")}`, dbNow],
      );
      await client.query("COMMIT");
      throw new AppError("VERSION_CONFLICT", {
        message: `存在待复核或争议事项，已暂停开奖：${blockers.reasons.join("；")}`,
        details: { reasons: blockers.reasons },
      });
    }

    // 锁定生效快照（每场至多一个 status='active'）
    const snapRes = await client.query<{
      id: string;
      cutoff_at: Date;
    }>(
      `SELECT "id"::text, "cutoff_at"
       FROM "giveaway_snapshots"
       WHERE "giveaway_id" = $1 AND "status" = 'active'
       FOR UPDATE`,
      [ga.id],
    );
    const snap = snapRes.rows[0];
    if (!snap) {
      throw new AppError("VERSION_CONFLICT", {
        message: "未找到生效的截止快照，请先执行冻结快照",
      });
    }

    // 锁定候选（按 entry_id ASC 确定性顺序输入洗牌）
    const candRes = await client.query<{
      entry_id: string;
      user_id: string;
      user_status: string;
    }>(
      `SELECT gc."entry_id"::text, ge."user_id"::text, u."status" AS user_status
       FROM "giveaway_candidates" gc
       INNER JOIN "giveaway_entries" ge ON ge."id" = gc."entry_id"
       INNER JOIN "users" u ON u."id" = ge."user_id"
       WHERE gc."snapshot_id" = $1
       ORDER BY gc."entry_id" ASC`,
      [snap.id],
    );

    const eligibleCandidates = candRes.rows.filter(
      (c) =>
        c.user_id !== ga.owner_id &&
        c.user_id !== ga.reviewer_id &&
        c.user_status !== "banned" &&
        c.user_status !== "closing" &&
        c.user_status !== "erased",
    );
    const eligibleCount = eligibleCandidates.length;

    // 锁定全部库存奖品单位（按 ordinal ASC 排序）
    const unitsRes = await client.query<{
      id: string;
      ordinal: number;
      kind: string;
      label: string;
    }>(
      `SELECT "id"::text, "ordinal", "kind", "label"
       FROM "prize_units"
       WHERE "giveaway_id" = $1 AND "state" = 'stock'
       ORDER BY "ordinal" ASC
       FOR UPDATE`,
      [ga.id],
    );
    const stockUnits = unitsRes.rows;

    // 人数不足 minimum：流标、释放库存、写无中奖通知（X020）
    if (eligibleCount < ga.minimum) {
      let drawId: string;
      try {
        const dIns = await client.query<{ id: string }>(
          `INSERT INTO "draws"
             ("giveaway_id", "snapshot_id", "rules_revision", "frozen_at",
              "eligible_count", "state", "committed_at", "next_position",
              "created_at", "updated_at")
           VALUES ($1, $2, $3, $4, $5, 'insufficient', $6, 1, $6, $6)
           RETURNING "id"::text`,
          [ga.id, snap.id, ga.rules_revision, snap.cutoff_at, eligibleCount, dbNow],
        );
        drawId = dIns.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          await client.query("ROLLBACK").catch(() => undefined);
          return executeGiveawayDraw({ ...params, rejectIfCommitted: false });
        }
        throw err;
      }

      await client.query(
        `UPDATE "giveaway_snapshots" SET "status" = 'frozen', "updated_at" = $2 WHERE "id" = $1`,
        [snap.id, dbNow],
      );

      // 释放全部库存
      const retRes = await client.query(
        `UPDATE "prize_units"
         SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
         WHERE "giveaway_id" = $1 AND "state" = 'stock'`,
        [ga.id, dbNow],
      );
      const returnedUnitCount = retRes.rowCount ?? 0;

      // 候选标记 not_selected
      if (eligibleCandidates.length > 0) {
        await client.query(
          `UPDATE "giveaway_entries"
           SET "state" = 'not_selected', "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = ANY($1::bigint[])`,
          [eligibleCandidates.map((c) => c.entry_id), dbNow],
        );
      }

      // 给每一位有效参与者写无中奖/流标站内通知
      for (const c of eligibleCandidates) {
        await client.query(
          `INSERT INTO "notifications"
             ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
           VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
           ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
          [
            c.user_id,
            `giveaway.insufficient:${ga.id}:${c.user_id}`,
            JSON.stringify({
              title: "活动未达最低人数，已流标",
              excerpt: `「${ga.title}」有效参与 ${eligibleCount} 人，低于最低门槛 ${ga.minimum} 人，本次无中奖结果。`,
              link: `/giveaways/${ga.id}`,
              giveawayId: ga.id,
            }),
            dbNow,
          ],
        );
      }

      await client.query(
        `UPDATE "giveaways"
         SET "state" = 'closed',
             "reason" = $2,
             "version" = "version" + 1,
             "updated_at" = $3
         WHERE "id" = $1`,
        [ga.id, `有效参与 ${eligibleCount} 人低于门槛 ${ga.minimum} 人，已流标并释放库存`, dbNow],
      );

      await client.query(
        `INSERT INTO "audit"
           ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES (NULL, 'giveaway.draw.insufficient', $1, $2, $3::jsonb, $4, 'ok')`,
        [
          `giveaway:${ga.id}`,
          "参与人数不足最低门槛，已流标",
          JSON.stringify({
            drawId,
            snapshotId: snap.id,
            eligibleCount,
            minimum: ga.minimum,
            returnedUnitCount,
          }),
          params.requestId ?? `sys_draw_${crypto.randomUUID().slice(0, 12)}`,
        ],
      );

      await client.query("COMMIT");
      return {
        giveawayId: ga.id,
        drawId,
        snapshotId: snap.id,
        state: "insufficient",
        eligibleCount,
        awardedCount: 0,
        returnedUnitCount,
        nextPosition: 1,
        alreadyCommitted: false,
        committedAt: dbNow.toISOString(),
      };
    }

    // 正常开奖：Fisher-Yates crypto.randomInt(0, i+1) 一次完整洗牌
    const shuffled = fisherYatesShuffle(eligibleCandidates);
    const awardedCount = Math.min(shuffled.length, stockUnits.length);
    const nextPosition = awardedCount + 1;
    const expiresAt = new Date(dbNow.getTime() + CLAIM_WINDOW_MS);

    let drawId: string;
    try {
      const dIns = await client.query<{ id: string }>(
        `INSERT INTO "draws"
           ("giveaway_id", "snapshot_id", "rules_revision", "frozen_at",
            "eligible_count", "state", "committed_at", "next_position",
            "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $5, 'committed', $6, $7, $6, $6)
         RETURNING "id"::text`,
        [ga.id, snap.id, ga.rules_revision, snap.cutoff_at, eligibleCount, dbNow, nextPosition],
      );
      drawId = dIns.rows[0]!.id;
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        await client.query("ROLLBACK").catch(() => undefined);
        return executeGiveawayDraw({ ...params, rejectIfCommitted: false });
      }
      throw err;
    }

    // 写入完整不可变随机排列 draw_order（position 从 1 开始）
    for (let i = 0; i < shuffled.length; i += 1) {
      const c = shuffled[i]!;
      await client.query(
        `INSERT INTO "draw_order"
           ("giveaway_id", "entry_id", "position", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $4)`,
        [ga.id, c.entry_id, i + 1, dbNow],
      );
    }

    // 分发首轮奖品（先分奖，剩余按次序作候补）
    const winnerEntryIds: string[] = [];
    for (let i = 0; i < awardedCount; i += 1) {
      const unit = stockUnits[i]!;
      const winner = shuffled[i]!;
      winnerEntryIds.push(winner.entry_id);

      await client.query(
        `UPDATE "prize_units"
         SET "state" = 'reserved', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1`,
        [unit.id, dbNow],
      );

      const awardIns = await client.query<{ id: string }>(
        `INSERT INTO "awards"
           ("giveaway_id", "unit_id", "entry_id", "round", "status", "expires_at",
            "created_at", "updated_at")
         VALUES ($1, $2, $3, 1, 'offered', $4, $5, $5)
         RETURNING "id"::text`,
        [ga.id, unit.id, winner.entry_id, expiresAt, dbNow],
      );

      await client.query(
        `UPDATE "giveaway_entries"
         SET "state" = 'won', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1`,
        [winner.entry_id, dbNow],
      );

      await client.query(
        `INSERT INTO "notifications"
           ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
         VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
         ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
        [
          winner.user_id,
          `giveaway.award_offered:${awardIns.rows[0]!.id}`,
          JSON.stringify({
            title: "恭喜中奖！请按时领取奖品",
            excerpt: `您在「${ga.title}」中获得「${unit.label}」，请于 7 日内前往领奖页确认。`,
            link: `/me/giveaways/${ga.id}/claim`,
            giveawayId: ga.id,
            awardId: awardIns.rows[0]!.id,
          }),
          dbNow,
        ],
      );
    }

    // 若人数 < 奖品总数 且 >= minimum，返还多余库存（X019）
    let returnedUnitCount = 0;
    if (stockUnits.length > awardedCount) {
      const leftoverIds = stockUnits.slice(awardedCount).map((u) => u.id);
      const retRes = await client.query(
        `UPDATE "prize_units"
         SET "state" = 'returned', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = ANY($1::bigint[])`,
        [leftoverIds, dbNow],
      );
      returnedUnitCount = retRes.rowCount ?? 0;
    }

    // 未中奖候选标记 not_selected 并写结果通知
    const nonWinners = shuffled.slice(awardedCount);
    if (nonWinners.length > 0) {
      await client.query(
        `UPDATE "giveaway_entries"
         SET "state" = 'not_selected', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = ANY($1::bigint[])`,
        [nonWinners.map((c) => c.entry_id), dbNow],
      );
      for (const c of nonWinners) {
        await client.query(
          `INSERT INTO "notifications"
             ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
           VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
           ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
          [
            c.user_id,
            `giveaway.not_selected:${ga.id}:${c.user_id}`,
            JSON.stringify({
              title: "开奖结果已公布（未中奖/候补）",
              excerpt: `「${ga.title}」已完成开奖，您当前未在首轮中奖名单中，如前序中奖者弃领将按候补顺序递补。`,
              link: `/giveaways/${ga.id}`,
              giveawayId: ga.id,
            }),
            dbNow,
          ],
        );
      }
    }

    // 锁定快照为 frozen
    await client.query(
      `UPDATE "giveaway_snapshots" SET "status" = 'frozen', "updated_at" = $2 WHERE "id" = $1`,
      [snap.id, dbNow],
    );

    const nextGaState = awardedCount > 0 ? "fulfilling" : "closed";
    await client.query(
      `UPDATE "giveaways"
       SET "state" = $2,
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "id" = $1`,
      [ga.id, nextGaState, dbNow],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'giveaway.drawn', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `giveaway.drawn:${ga.id}`,
        ga.id,
        JSON.stringify({
          giveawayId: ga.id,
          drawId,
          snapshotId: snap.id,
          eligibleCount,
          awardedCount,
          returnedUnitCount,
        }),
        dbNow,
      ],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES (NULL, 'giveaway.draw.commit', $1, '无偏 Fisher-Yates (crypto.randomInt) 开奖已提交', $2::jsonb, $3, 'ok')`,
      [
        `giveaway:${ga.id}`,
        JSON.stringify({
          drawId,
          snapshotId: snap.id,
          eligibleCount,
          awardedCount,
          returnedUnitCount,
          nextPosition,
        }),
        params.requestId ?? `sys_draw_${crypto.randomUUID().slice(0, 12)}`,
      ],
    );

    await client.query("COMMIT");
    return {
      giveawayId: ga.id,
      drawId,
      snapshotId: snap.id,
      state: "committed",
      eligibleCount,
      awardedCount,
      returnedUnitCount,
      nextPosition,
      alreadyCommitted: false,
      committedAt: dbNow.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 管理员（仅 owner + 近期二步）重试失败作业（POST /api/admin/giveaways/[id]/retry，R032）：
 * - 对已提交开奖发起重抽/重排意图返回 409 DRAW_ALREADY_COMMITTED
 * - 未提交开奖时按现有快照安全执行开奖；已提交时仅重放失败的 outbox 消息任务，绝不改排列
 */
export async function retryFailedGiveawayJob(params: {
  actor: AuthActor;
  giveawayId: string;
  reason: string;
  requestId: string;
  now?: Date;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "重试活动作业须完成近期二步认证",
    });
  }
  await assertAuthorized(params.actor, "site:upgrade", {}, { now: params.now });

  const db = getAppPool();
  const drawRes = await db.query<{ state: string }>(
    `SELECT "state" FROM "draws" WHERE "giveaway_id" = $1`,
    [params.giveawayId],
  );
  const drawState = drawRes.rows[0]?.state;

  // 若开奖已提交，严禁重抽或重排（R032）
  if (drawState === "committed" || drawState === "insufficient") {
    throw new AppError("DRAW_ALREADY_COMMITTED", {
      message: "开奖结果已提交锁定，禁止重抽或重排；仅允许自动投递重试失败消息",
    });
  }

  return executeGiveawayDraw({
    giveawayId: params.giveawayId,
    requestId: params.requestId,
    rejectIfCommitted: true,
    now: params.now,
  });
}
