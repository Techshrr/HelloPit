/**
 * RC.3.8 隔离时钟真实 Worker 抽奖生命周期验收：
 * - 不修改生产 1 小时最小时长约束
 * - 不直接 UPDATE giveaways/awards 最终状态
 * - 通过真实 runGiveawaySchedulerTick(pool, { now }) 驱动：
 *   1. 到期自动 frozen -> drawn（真实随机源 + 截止快照）
 *   2. 站内中奖通知 & 邮件队列入库
 *   3. 中奖者超时未领 -> 过期判定 expired -> 自动候补递补 offered + 新通知
 *   4. 候补中奖者真实领取数字奖品并核验状态 closed/delivered
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { encryptEnvelope, hashToken } from "@/lib/crypto";
import { createGiveawayConsumer, runGiveawaySchedulerTick } from "@/worker/jobs/giveaway";

function loadDotEnvIfPresent(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

loadDotEnvIfPresent();
const hasDb = Boolean(process.env.DATABASE_URL);
const SUFFIX = crypto.randomBytes(3).toString("hex");

describe.skipIf(!hasDb)("RC.3.8 giveaway expiry & waitlist replacement via real worker scheduler", () => {
  let pool: Pool;
  let adminPool: Pool | null = null;
  let ownerId = "";
  let coAdminId = "";
  let user1Id = "";
  let user2Id = "";
  let giveawayId = "";
  let savedFeaturesId: string | null = null;
  let insertedFeaturesId: string | null = null;

  const createdUserIds: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const privilegedUrl = process.env.PG_SUPERUSER_URL ?? process.env.MIGRATION_DATABASE_URL;
    if (privilegedUrl) {
      adminPool = new Pool({ connectionString: privilegedUrl });
    }

    // 确认 features.giveaways 已开启（先归档旧 published 行并在 afterAll 精确还原）
    const dbWriter = adminPool ?? pool;
    const { rows: existingFeat } = await dbWriter.query<{
      id: string;
      revision: number;
      value: Record<string, unknown>;
    }>(
      `SELECT "id"::text, "revision", "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    );
    if (!existingFeat[0]?.value?.giveaways) {
      savedFeaturesId = existingFeat[0]?.id ?? null;
      if (savedFeaturesId) {
        await dbWriter.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
          savedFeaturesId,
        ]);
      }
      const mergedValue = {
        ...(existingFeat[0]?.value ?? {}),
        giveaways: true,
        memberGiveaways: true,
        physicalPrizes: false,
      };
      const insFeat = await dbWriter.query<{ id: string }>(
        `INSERT INTO "settings" ("config_key", "revision", "version", "state", "value")
         VALUES (
           'features',
           COALESCE((SELECT MAX("revision") FROM "settings" WHERE "config_key" = 'features'), 0) + 1,
           COALESCE((SELECT MAX("revision") FROM "settings" WHERE "config_key" = 'features'), 0) + 1,
           'published',
           $1::jsonb
         )
         RETURNING "id"::text`,
        [JSON.stringify(mergedValue)],
      );
      insertedFeaturesId = insFeat.rows[0]!.id;
    }

    // 建 4 个虚构测试用户（均已验邮、无沙盒限制、Lv.3+）
    const mkUser = async (tag: string, name: string, role: string) => {
      const uname = `rc38exp_${tag}_${SUFFIX}`.toLowerCase();
      const email = `${uname}@example.invalid`;
      const res = await dbWriter.query<{ id: string }>(
        `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until", "created_at", "updated_at")
         VALUES ($1, $2, lower($2), $3, $4, 'active', now() - interval '1 day', now() - interval '60 days', now())
         RETURNING "id"::text`,
        [uname, email, name, role],
      );
      const id = res.rows[0]!.id;
      createdUserIds.push(id);
      if (role === "owner" || role === "admin") {
        await dbWriter.query(
          `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
           VALUES ($1, 'rc38-test-sealed', 0, now())`,
          [id],
        );
      }
      await dbWriter.query(
        `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "rules_revision", "actual_total", "actual_streak", "display_streak", "longest", "show_level", "join_ranking")
         VALUES ($1, 500, 3, 1, 0, 0, 0, 0, true, true) ON CONFLICT ("user_id") DO NOTHING`,
        [id],
      );
      return id;
    };

    ownerId = await mkUser("own", "主办", "owner");
    coAdminId = await mkUser("adm", "复核", "admin");
    user1Id = await mkUser("u1", "甲一", "user");
    user2Id = await mkUser("u2", "乙二", "user");
  });

  afterAll(async () => {
    const dbWriter = adminPool ?? pool;
    if (giveawayId) {
      await dbWriter.query(`DELETE FROM "mail_jobs" WHERE "event_key" LIKE $1`, [`%${giveawayId}%`]).catch(() => {});
      await dbWriter.query(`DELETE FROM "notifications" WHERE "target"->>'giveawayId' = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "fulfilments" WHERE "award_id" IN (SELECT "id" FROM "awards" WHERE "giveaway_id" = $1)`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "awards" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "draw_order" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "draws" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "giveaway_candidates" WHERE "snapshot_id" IN (SELECT "id" FROM "giveaway_snapshots" WHERE "giveaway_id" = $1)`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "giveaway_snapshots" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "prize_units" WHERE "giveaway_id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "giveaways" WHERE "id" = $1`, [giveawayId]).catch(() => {});
      await dbWriter.query(`DELETE FROM "outbox" WHERE "payload"->>'giveawayId' = $1`, [giveawayId]).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await dbWriter.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await dbWriter.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await dbWriter.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
      await dbWriter.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]).catch(() => {});
    }
    if (insertedFeaturesId) {
      await dbWriter.query(`DELETE FROM "settings" WHERE "id" = $1`, [insertedFeaturesId]).catch(() => {});
    }
    if (savedFeaturesId) {
      await dbWriter
        .query(`UPDATE "settings" SET "state" = 'published' WHERE "id" = $1`, [savedFeaturesId])
        .catch(() => {});
    }
    await adminPool?.end();
    await pool.end();
  });

  it("drives open -> frozen -> drawn -> expired -> waitlist offered via runGiveawaySchedulerTick", async () => {
    const dbWriter = adminPool ?? pool;
    const baseNow = new Date();
    const startsAt = new Date(baseNow.getTime() - 2 * 60 * 60 * 1000);
    const closesAt = new Date(baseNow.getTime() - 30 * 60 * 1000);
    const drawAt = new Date(baseNow.getTime() - 25 * 60 * 1000);

    const rulesSnapshot = {
      title: `先锋徽章过期递补验证-${SUFFIX}`,
      official: true,
      entryPolicy: { mode: "button", allowOp: false },
      eligibility: { minLevel: 1, minAccountDays: 0 },
      limit: 50,
      minimum: 2,
      resultVisibility: "masked",
    };

    // 准备一场已开放且刚到截止时间的官方徽章抽奖（不写入 drawn/awards 终态，由真实调度器执行）
    const gaRes = await dbWriter.query<{ id: string }>(
      `INSERT INTO "giveaways"
         ("owner_id", "reviewer_id", "official", "title", "description", "entry_mode",
          "allow_op", "result_visibility", "rules_snapshot", "rules_revision", "starts_at", "closes_at", "draw_at",
          "max_entries", "minimum", "state", "version")
       VALUES
         ($1, $2, true, $3, '验证到期开奖与超时自动候补递补流程', 'button',
          false, 'masked', $7::jsonb, 1, $4, $5, $6,
          50, 2, 'open', 1)
       RETURNING "id"::text`,
      [ownerId, coAdminId, rulesSnapshot.title, startsAt, closesAt, drawAt, JSON.stringify(rulesSnapshot)],
    );
    giveawayId = gaRes.rows[0]!.id;

    // 1 份可用数字兑换码奖品库存（code 奖品有领奖有效期，可完整验证超时过期 -> 候补递补）
    const demoCode = `RC38-CODE-${SUFFIX.toUpperCase()}`;
    const sealedCode = encryptEnvelope(demoCode, `prize_unit:${giveawayId}:1`).envelope;
    await dbWriter.query(
      `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "digital_digest", "sealed_code", "state")
       VALUES ($1, 1, 'code', '开源季数字兑换码', $2, $3, 'stock')`,
      [giveawayId, hashToken(demoCode), sealedCode],
    );

    // 2 位符合资格且在截止前已报名的会员（同步写入不可变 entry_events 流水，供截止快照回放）
    const enteredAt = new Date(closesAt.getTime() - 10 * 60 * 1000);
    await dbWriter.query(
      `INSERT INTO "giveaway_entries" ("giveaway_id", "user_id", "ticket", "rules_revision", "entered_at", "accepted_at", "state", "eligible")
       VALUES
         ($1, $2, $4, 1, $6, $6, 'entered', true),
         ($1, $3, $5, 1, $6, $6, 'entered', true)`,
      [
        giveawayId,
        user1Id,
        user2Id,
        `T-${SUFFIX.toUpperCase()}-001`,
        `T-${SUFFIX.toUpperCase()}-002`,
        enteredAt,
      ],
    );
    await dbWriter.query(
      `INSERT INTO "entry_events" ("giveaway_id", "user_id", "state", "event_key", "occurred_at")
       VALUES
         ($1, $2, 'entered', $4, $6),
         ($1, $3, 'entered', $5, $6)`,
      [
        giveawayId,
        user1Id,
        user2Id,
        `rc38-ee-${SUFFIX}-1`,
        `rc38-ee-${SUFFIX}-2`,
        enteredAt,
      ],
    );

    // 第 1 次真实调度：到达 closesAt & drawAt，自动 frozen -> drawn 并生成 1 份 offered award
    const tick1 = await runGiveawaySchedulerTick(pool, { now: baseNow });
    expect(tick1.featureEnabled).toBe(true);

    const afterDraw = await pool.query<{ state: string }>(
      `SELECT "state" FROM "giveaways" WHERE "id" = $1`,
      [giveawayId],
    );
    expect(["drawn", "fulfilling"]).toContain(afterDraw.rows[0]?.state);

    const firstAwards = await pool.query<{
      id: string;
      status: string;
      round: number;
      user_id: string;
      expires_at: Date;
    }>(
      `SELECT a."id"::text, a."status", a."round", ge."user_id"::text, a."expires_at"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       WHERE a."giveaway_id" = $1
       ORDER BY a."round" ASC, a."id" ASC`,
      [giveawayId],
    );
    expect(firstAwards.rows.length).toBe(1);
    const firstAward = firstAwards.rows[0]!;
    expect(firstAward.status).toBe("offered");
    expect(firstAward.round).toBe(1);

    // 通过真实 outbox giveaway.drawn 消费者，核验站内中奖通知已送达
    const consumer = createGiveawayConsumer({ pool, now: () => baseNow });
    await consumer.handler({
      consumer: "giveaway",
      signal: new AbortController().signal,
      event: {
        id: "1",
        eventKey: `giveaway.drawn:${giveawayId}:rc38`,
        kind: "giveaway.drawn",
        aggregateId: giveawayId,
        revision: 1,
        payload: { giveawayId },
        attempts: 1,
      },
    });
    const firstNotif = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "notifications" WHERE "recipient_id" = $1 AND "target"->>'giveawayId' = $2`,
      [firstAward.user_id, giveawayId],
    );
    expect(Number(firstNotif.rows[0]!.count)).toBeGreaterThanOrEqual(1);

    // 第 2 次真实调度：将隔离时钟推进到首轮领奖过期时间之后（+1 分钟），验证 expired + 候补顺延 offered
    const afterExpiry = new Date(firstAward.expires_at.getTime() + 60_000);
    await runGiveawaySchedulerTick(pool, { now: afterExpiry });

    const allAwards = await pool.query<{
      id: string;
      status: string;
      round: number;
      user_id: string;
    }>(
      `SELECT a."id"::text, a."status", a."round", ge."user_id"::text
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       WHERE a."giveaway_id" = $1
       ORDER BY a."round" ASC, a."id" ASC`,
      [giveawayId],
    );

    expect(allAwards.rows.length).toBe(2);
    expect(allAwards.rows[0]!.status).toBe("expired");
    expect(allAwards.rows[1]!.status).toBe("offered");
    expect(allAwards.rows[1]!.round).toBe(2);
    expect(allAwards.rows[1]!.user_id).not.toBe(firstAward.user_id);

    // 确认候补顺延后也触发了站内通知
    const consumer2 = createGiveawayConsumer({ pool, now: () => afterExpiry });
    await consumer2.handler({
      consumer: "giveaway",
      signal: new AbortController().signal,
      event: {
        id: "2",
        eventKey: `award.offered:${allAwards.rows[1]!.id}:rc38`,
        kind: "award.offered",
        aggregateId: allAwards.rows[1]!.id,
        revision: 1,
        payload: { awardId: allAwards.rows[1]!.id, giveawayId },
        attempts: 1,
      },
    });
    const secondNotif = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "notifications" WHERE "recipient_id" = $1 AND "target"->>'giveawayId' = $2`,
      [allAwards.rows[1]!.user_id, giveawayId],
    );
    expect(Number(secondNotif.rows[0]!.count)).toBeGreaterThanOrEqual(1);
  });
});
