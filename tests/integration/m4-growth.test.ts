import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { isAppError } from "@/lib/http/errors";
import { getPublicUserProfile } from "@/modules/account/profile";
import {
  ensureGrowthAccount,
  getGrowthOverview,
  grantXpEntry,
  reconcileGrowthAccount,
  reverseXpEntry,
  updateGrowthVisibility,
} from "@/modules/growth";
import {
  getCheckInCalendar,
  performActualCheckIn,
  performRepairCheckIn,
} from "@/modules/checkins";
import {
  claimTask,
  grantBadgeSource,
  listUserTasks,
  recordTaskEvent,
  revokeBadgeSource,
} from "@/modules/tasks";
import {
  getMyRank,
  getPublicRankings,
  rebuildRankingSnapshot,
} from "@/modules/rankings";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("M4 growth/checkins/tasks/rankings PostgreSQL 集成测试 (X001–X013)", () => {
  const tag = `m4gr_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCaseIds: string[] = [];
  const createdTaskDefIds: string[] = [];
  const createdBadgeIds: string[] = [];
  const createdRankRevisions: Array<{ board: string; period: string; startDay: string }> = [];

  async function createTestUser(
    suffix: string,
    opts: {
      createdAt?: string;
      status?: string;
      verified?: boolean;
      bio?: string;
    } = {},
  ): Promise<{ id: string; username: string }> {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const verifiedAt = opts.verified === false ? null : new Date();
    const createdAt = opts.createdAt ? new Date(opts.createdAt) : new Date("2025-01-01T00:00:00Z");
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "bio", "role", "status", "verified_at", "auth_epoch", "sandbox_until", "reputation", "received_likes", "created_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, 'user', $5, $6, 0, now() - interval '10 days', 100, 0, $7, $7)
       RETURNING "id"::text`,
      [username, email, `成长测试_${suffix}`, opts.bio ?? "测试简介", opts.status ?? "active", verifiedAt, createdAt],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    return { id, username };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    appPool = new Pool({ connectionString: process.env.DATABASE_URL });
  });

  afterAll(async () => {
    const safeRun = async (sql: string, params: unknown[]) => {
      try {
        await migrationPool.query(sql, params);
      } catch {
        // 单步失败不中断后续清理，确保不留脏数据
      }
    };

    try {
      if (createdUserIds.length > 0) {
        await safeRun(
          `DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]) OR ("payload"->>'userId') = ANY($2::text[])`,
          [createdUserIds, createdUserIds],
        );
        await safeRun(`DELETE FROM "outbox" WHERE "event_key" LIKE $1`, [`%${tag}%`]);
        await safeRun(`DELETE FROM "bookmarks" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "comments" WHERE "author_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "topics" WHERE "author_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(
          `DELETE FROM "progress_events" WHERE "instance_id" IN (SELECT "id" FROM "task_instances" WHERE "user_id" = ANY($1::bigint[]))`,
          [createdUserIds],
        );
        await safeRun(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "badge_sources" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "user_badges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "checkins" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "rank_rows" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await safeRun(`DELETE FROM "restrictions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
      }

      if (createdTopicIds.length > 0) {
        await safeRun(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await safeRun(`DELETE FROM "bookmarks" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await safeRun(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }

      if (createdCaseIds.length > 0) {
        await safeRun(`DELETE FROM "restrictions" WHERE "case_id" = ANY($1::bigint[])`, [createdCaseIds]);
        await safeRun(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [createdCaseIds]);
      }

      if (createdCategoryIds.length > 0) {
        await safeRun(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }

      if (createdTaskDefIds.length > 0) {
        await safeRun(`DELETE FROM "task_instances" WHERE "definition_id" = ANY($1::bigint[])`, [createdTaskDefIds]);
        await safeRun(`DELETE FROM "task_definitions" WHERE "id" = ANY($1::bigint[])`, [createdTaskDefIds]);
      }

      if (createdBadgeIds.length > 0) {
        await safeRun(`DELETE FROM "badge_sources" WHERE "badge_id" = ANY($1::bigint[])`, [createdBadgeIds]);
        await safeRun(`DELETE FROM "user_badges" WHERE "badge_id" = ANY($1::bigint[])`, [createdBadgeIds]);
        await safeRun(`DELETE FROM "badges" WHERE "id" = ANY($1::bigint[])`, [createdBadgeIds]);
      }

      if (createdUserIds.length > 0) {
        await safeRun(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
    } finally {
      await migrationPool.end();
      await appPool.end();
      await closeAllPools();
    }
  });

  it("X001–X004: 唯一键幂等、反向冲正不覆盖原行、40 XP 贡献日上限截断、visibility 联动", async () => {
    const u = await createTestUser("ledger");

    // 1. 同一 source_key 投递 3 次仅入 1 行（99 XP -> Lv.2）
    const client1 = await appPool.connect();
    try {
      await client1.query("BEGIN");
      const r1 = await grantXpEntry(client1, {
        userId: u.id,
        sourceKey: `test:${tag}:base99`,
        kind: "adjustment",
        rawXp: 99,
        day: "2026-12-20",
        reason: "测试基线 99 XP",
      });
      const r2 = await grantXpEntry(client1, {
        userId: u.id,
        sourceKey: `test:${tag}:base99`,
        kind: "adjustment",
        rawXp: 99,
        day: "2026-12-20",
        reason: "测试重复投递",
      });
      const r3 = await grantXpEntry(client1, {
        userId: u.id,
        sourceKey: `test:${tag}:base99`,
        kind: "adjustment",
        rawXp: 99,
        day: "2026-12-20",
        reason: "测试第三次投递",
      });
      await client1.query("COMMIT");
      expect(r1.duplicate).toBe(false);
      expect(r2.duplicate).toBe(true);
      expect(r3.duplicate).toBe(true);
      expect(r1.newLevel).toBe(2);
    } finally {
      client1.release();
    }

    // 2. 再 +1 -> Lv.3 进度归零（X001）
    const client2 = await appPool.connect();
    try {
      await client2.query("BEGIN");
      const up = await grantXpEntry(client2, {
        userId: u.id,
        sourceKey: `test:${tag}:plus1`,
        kind: "task",
        rawXp: 1,
        day: "2026-12-20",
        reason: "跨级测试 +1",
      });
      await client2.query("COMMIT");
      expect(up.newXp).toBe(100);
      expect(up.newLevel).toBe(3);
      expect(up.leveledUp).toBe(true);
    } finally {
      client2.release();
    }

    // 3. 冲正插入反向行引用 previous_id，净值 0，原行不变（X002）
    const client3 = await appPool.connect();
    try {
      await client3.query("BEGIN");
      const rev = await reverseXpEntry(client3, {
        userId: u.id,
        originalSourceKey: `test:${tag}:plus1`,
        reversalSourceKey: `test:${tag}:plus1:rev`,
        reason: "撤销跨级奖励",
      });
      await client3.query("COMMIT");
      expect(rev.found).toBe(true);
      expect(rev.delta).toBe(-1);
      expect(rev.previousEntryId).toBeTruthy();
      expect(rev.newXp).toBe(99);
    } finally {
      client3.release();
    }

    // 4. 自然贡献日上限 40 XP：先入 38 XP，再采纳 15 只入 2 XP；撤销只冲 2 XP；任务不占 40 XP（X003）
    const contribDay = "2026-12-21";
    const client4 = await appPool.connect();
    try {
      await client4.query("BEGIN");
      // 模拟当天已通过自然贡献计入 38 XP
      await client4.query(
        `INSERT INTO "xp_entries" ("user_id", "source_key", "kind", "delta", "day", "reason", "revision")
         VALUES ($1, $2, 'like', 38, $3::date, '模拟当日获赞累计 38', 1)`,
        [u.id, `test:${tag}:seed38`, contribDay],
      );
      await client4.query(
        `UPDATE "growth_accounts" SET "xp" = "xp" + 38 WHERE "user_id" = $1`,
        [u.id],
      );

      const capped = await grantXpEntry(client4, {
        userId: u.id,
        sourceKey: `test:${tag}:accepted15`,
        kind: "accepted",
        rawXp: 15,
        day: contribDay,
        reason: "答案被采纳",
      });
      expect(capped.delta).toBe(2);
      expect(capped.reason).toContain("截断");

      // 任务奖金不占 40 XP 上限
      const taskBonus = await grantXpEntry(client4, {
        userId: u.id,
        sourceKey: `test:${tag}:task_no_cap`,
        kind: "task",
        rawXp: 20,
        day: contribDay,
        reason: "任务奖励不受 40 上限",
      });
      expect(taskBonus.delta).toBe(20);

      // 撤销刚才截断实发 2 XP 的采纳 -> 只冲 -2 XP
      const revCapped = await reverseXpEntry(client4, {
        userId: u.id,
        originalSourceKey: `test:${tag}:accepted15`,
        reversalSourceKey: `test:${tag}:accepted15:rev`,
        reason: "取消采纳冲正",
      });
      expect(revCapped.delta).toBe(-2);

      // 撤销后不重开当日 40 XP 额度（因为原行仍计入已用额度 38+2=40）
      const blocked = await grantXpEntry(client4, {
        userId: u.id,
        sourceKey: `test:${tag}:after_rev_topic`,
        kind: "topic",
        rawXp: 5,
        day: contribDay,
        reason: "撤销后新主题",
      });
      expect(blocked.delta).toBe(0);

      await client4.query("COMMIT");
    } finally {
      client4.release();
    }

    // 对账一致性
    const rec = await reconcileGrowthAccount(u.id, appPool);
    expect(rec.ok).toBe(true);

    // 5. visibility 联动：showLevel=false 强制 joinRanking=false，公开 Profile 不露精确 XP（X004）
    const visOn = await updateGrowthVisibility(u.id, { showLevel: true, joinRanking: true });
    expect(visOn.showLevel).toBe(true);
    expect(visOn.joinRanking).toBe(true);

    const profileOn = await getPublicUserProfile({ username: u.username });
    expect(profileOn.growth?.level).toBeGreaterThanOrEqual(1);
    expect("xp" in (profileOn.growth ?? {})).toBe(false);

    const visOff = await updateGrowthVisibility(u.id, { showLevel: false, joinRanking: true });
    expect(visOff.showLevel).toBe(false);
    expect(visOff.joinRanking).toBe(false);

    const profileOff = await getPublicUserProfile({ username: u.username });
    expect(profileOff.growth).toBeUndefined();

    const ov = await getGrowthOverview(u.id);
    expect(ov.showLevel).toBe(false);
    expect(ov.joinRanking).toBe(false);
  });

  it("X005: 50 并发抢签同一天恰 1 行签到、1 份奖励、1 任务事件", async () => {
    const u = await createTestUser("race50");
    const fixedNow = new Date("2026-12-26T04:00:00Z");

    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        performActualCheckIn(u.id, { overrideNow: fixedNow }),
      ),
    );

    const firstWins = results.filter((r) => !r.already);
    const replays = results.filter((r) => r.already);
    expect(firstWins).toHaveLength(1);
    expect(replays).toHaveLength(49);
    expect(firstWins[0]!.xp).toBe(5);

    const ckCount = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "checkins" WHERE "user_id" = $1`,
      [u.id],
    );
    const xpCount = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = $1 AND "kind" = 'checkin'`,
      [u.id],
    );
    const obCount = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "outbox" WHERE "aggregate_id" = $1 AND "kind" = 'checkin.recorded'`,
      [u.id],
    );
    expect(Number(ckCount.rows[0]!.cnt)).toBe(1);
    expect(Number(xpCount.rows[0]!.cnt)).toBe(1);
    expect(Number(obCount.rows[0]!.cnt)).toBe(1);
  }, 20_000);

  it("X006–X007: 跨月及闰日连签不断；第 7/30 日实签实发 5+10=15 与 5+30=35 XP", async () => {
    const u = await createTestUser("streak30");
    // 2028-02-15 起连续实签 30 天（跨越 2028-02-28 -> 2028-02-29 -> 2028-03-01）
    const startUtc = new Date("2028-02-15T04:00:00Z");
    let day7Receipt: Awaited<ReturnType<typeof performActualCheckIn>> | null = null;
    let day30Receipt: Awaited<ReturnType<typeof performActualCheckIn>> | null = null;

    for (let i = 0; i < 30; i++) {
      const d = new Date(startUtc.getTime() + i * 86_400_000);
      const r = await performActualCheckIn(u.id, { overrideNow: d });
      if (i === 6) day7Receipt = r;
      if (i === 29) day30Receipt = r;
    }

    expect(day7Receipt!.actualStreak).toBe(7);
    expect(day7Receipt!.xp).toBe(15); // 5 + 10
    expect(day30Receipt!.actualStreak).toBe(30);
    expect(day30Receipt!.xp).toBe(35); // 5 + 30
    expect(day30Receipt!.totalActual).toBe(30);
  }, 20_000);

  it("X008–X009: 跨月补签配额计入操作月；1–3实签、4漏、5–7实签补4 -> 展示7/实签6/实际连签3/无7日奖励", async () => {
    const u = await createTestUser("repair");

    // 实签 2026-11-28, 29, 30，漏 2026-12-01，实签 2026-12-02, 03, 04
    const actualDays = [
      "2026-11-28T04:00:00Z",
      "2026-11-29T04:00:00Z",
      "2026-11-30T04:00:00Z",
      "2026-12-02T04:00:00Z",
      "2026-12-03T04:00:00Z",
      "2026-12-04T04:00:00Z",
    ];
    for (const iso of actualDays) {
      await performActualCheckIn(u.id, { overrideNow: new Date(iso) });
    }

    const beforeCal = await getCheckInCalendar(u.id, "2026-12", {
      overrideNow: new Date("2026-12-04T06:00:00Z"),
    });
    expect(beforeCal.displayStreak).toBe(3);
    expect(beforeCal.actualStreak).toBe(3);
    expect(beforeCal.totalActual).toBe(6);

    // 补签 2026-12-01（不补发 XP、不触发 7 日奖金）
    const rep = await performRepairCheckIn(u.id, "2026-12-01", {
      confirm: true,
      overrideNow: new Date("2026-12-04T06:00:00Z"),
    });
    expect(rep.kind).toBe("repair");
    expect(rep.xp).toBe(0);
    expect(rep.streak).toBe(7);
    expect(rep.totalActual).toBe(6);
    expect(rep.actualStreak).toBe(3);
    expect(rep.milestoneBonus).toBe(0);

    // 确认无 7 日里程碑 XP 记录，总 XP 仅 6 * 5 = 30
    const xpSum = await migrationPool.query<{ total: string }>(
      `SELECT COALESCE(SUM("delta"), 0)::text AS total FROM "xp_entries" WHERE "user_id" = $1`,
      [u.id],
    );
    expect(Number(xpSum.rows[0]!.total)).toBe(30);

    // 本月第二次补签返回 409 REPAIR_QUOTA_USED（X008）
    let errCode = "";
    try {
      await performRepairCheckIn(u.id, "2026-11-27", {
        confirm: true,
        overrideNow: new Date("2026-12-04T06:00:00Z"),
      });
    } catch (err) {
      if (isAppError(err)) errCode = err.code;
    }
    expect(errCode).toBe("REPAIR_QUOTA_USED");

    // 补签跨月窗口：测试新用户跨月补上月缺口计入操作月
    const u2 = await createTestUser("cross_month");
    const repCross = await performRepairCheckIn(u2.id, "2026-11-30", {
      confirm: true,
      overrideNow: new Date("2026-12-03T06:00:00Z"),
    });
    expect(repCross.day).toBe("2026-11-30");
    const amRes = await migrationPool.query<{ action_month: string }>(
      `SELECT "action_month" FROM "checkins" WHERE "user_id" = $1 AND "day" = '2026-11-30'::date`,
      [u2.id],
    );
    expect(amRes.rows[0]!.action_month).toBe("2026-12");
  });

  it("X010–X011: 并发双击领奖仅发 1 次；每日零点截止；badge_sources 多来源撤回保护", async () => {
    const u = await createTestUser("tasks");

    // 1. profile 任务（已验证+有bio）并发双击领取仅发 1 份奖励
    const taskList = await listUserTasks(u.id);
    const profileTask = taskList.items.find((t) => t.slug === "profile");
    expect(profileTask).toBeTruthy();
    expect(profileTask!.state).toBe("claimable");

    const [c1, c2, c3] = await Promise.all([
      claimTask(u.id, profileTask!.id),
      claimTask(u.id, profileTask!.id),
      claimTask(u.id, profileTask!.id),
    ]);
    const claimedOnce = [c1, c2, c3].filter((x) => x.state === "claimed");
    const alreadyClaimed = [c1, c2, c3].filter((x) => x.state === "already_claimed");
    expect(claimedOnce).toHaveLength(1);
    expect(alreadyClaimed).toHaveLength(2);

    const taskXpCount = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = $1 AND "source_key" = 'task:profile:once:claim'`,
      [u.id],
    );
    expect(Number(taskXpCount.rows[0]!.cnt)).toBe(1);

    // 2. 每日任务跨日过期拒绝 409 TASK_NOT_READY
    const defRes = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "task_definitions" WHERE "slug" = 'check_today' AND "state" = 'published' LIMIT 1`,
    );
    const oldDaily = await migrationPool.query<{ id: string }>(
      `INSERT INTO "task_instances"
         ("user_id", "definition_id", "task_key", "period", "progress", "snapshot", "state", "expires_at")
       VALUES ($1, $2, 'check_today', '2020-01-01', 1, $3::jsonb, 'claimable', '2020-01-01T16:00:00Z'::timestamptz)
       RETURNING "id"::text`,
      [
        u.id,
        defRes.rows[0]!.id,
        JSON.stringify({ slug: "check_today", title: "今日签到", periodType: "day", event: "check_today", target: 1, xp: 2 }),
      ],
    );
    let expCode = "";
    try {
      await claimTask(u.id, oldDaily.rows[0]!.id);
    } catch (err) {
      if (isAppError(err)) expCode = err.code;
    }
    expect(expCode).toBe("TASK_NOT_READY");

    // 3. badge_sources 多来源撤回保护（X011）
    const bRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "badges" ("slug", "name", "icon", "color", "priority", "system")
       VALUES ($1, '多来源徽章', 'Award', '#2563eb', 50, false)
       RETURNING "id"::text`,
      [`${tag}_multi`],
    );
    const badgeId = bRes.rows[0]!.id;
    createdBadgeIds.push(badgeId);

    const cl = await appPool.connect();
    try {
      await cl.query("BEGIN");
      await grantBadgeSource(cl, {
        userId: u.id,
        badgeId,
        sourceKey: "task:achievement:1",
        reason: "成就授予",
      });
      await grantBadgeSource(cl, {
        userId: u.id,
        badgeId,
        sourceKey: "admin:manual:case_9",
        reason: "管理员手授",
      });

      // 撤销成就来源 -> 仍有管理员来源，user_badges 不被移除
      const rev1 = await revokeBadgeSource(cl, {
        userId: u.id,
        badgeId,
        sourceKey: "task:achievement:1",
      });
      expect(rev1.remainingSources).toBe(1);
      expect(rev1.badgeRemoved).toBe(false);

      const ub1 = await cl.query<{ revoked_at: Date | null }>(
        `SELECT "revoked_at" FROM "user_badges" WHERE "user_id" = $1 AND "badge_id" = $2`,
        [u.id, badgeId],
      );
      expect(ub1.rows[0]!.revoked_at).toBeNull();

      // 撤销最后一个来源 -> user_badges 才置位 revoked_at
      const rev2 = await revokeBadgeSource(cl, {
        userId: u.id,
        badgeId,
        sourceKey: "admin:manual:case_9",
      });
      expect(rev2.remainingSources).toBe(0);
      expect(rev2.badgeRemoved).toBe(true);

      const ub2 = await cl.query<{ revoked_at: Date | null }>(
        `SELECT "revoked_at" FROM "user_badges" WHERE "user_id" = $1 AND "badge_id" = $2`,
        [u.id, badgeId],
      );
      expect(ub2.rows[0]!.revoked_at).not.toBeNull();
      await cl.query("COMMIT");
    } finally {
      cl.release();
    }

    // 验证 recordTaskEvent 去重（同 eventKey 投递两次仅计 1）
    const tdRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "task_definitions"
         ("slug", "revision", "title", "period_type", "event", "target", "xp", "starts_at", "state")
       VALUES ($1, 1, '测试去重任务', 'lifetime', 'useful_answers', 2, 10, now() - interval '1 day', 'published')
       RETURNING "id"::text`,
      [`${tag}_dedup`],
    );
    createdTaskDefIds.push(tdRes.rows[0]!.id);
    const evClient = await appPool.connect();
    try {
      await evClient.query("BEGIN");
      await recordTaskEvent(evClient, {
        userId: u.id,
        event: "useful_answers",
        eventKey: `${tag}:ev1`,
      });
      await recordTaskEvent(evClient, {
        userId: u.id,
        event: "useful_answers",
        eventKey: `${tag}:ev1`,
      });
      await evClient.query("COMMIT");
    } finally {
      evClient.release();
    }
    const instRes = await migrationPool.query<{ progress: number }>(
      `SELECT "progress" FROM "task_instances" WHERE "user_id" = $1 AND "task_key" = $2`,
      [u.id, `${tag}_dedup`],
    );
    expect(instRes.rows[0]!.progress).toBe(1);
  });

  it("X012–X013: 排行榜同分同名次(1,1,3)；读取端实时排除退出/隐藏/封禁/注销用户", async () => {
    const u1 = await createTestUser("rk1");
    const u2 = await createTestUser("rk2");
    const u3 = await createTestUser("rk3");
    const uHide = await createTestUser("rkhide");
    const uBan = await createTestUser("rkban");

    const cl = await appPool.connect();
    try {
      await cl.query("BEGIN");
      for (const [u, score] of [
        [u1, 9000],
        [u2, 9000],
        [u3, 8000],
        [uHide, 9500],
        [uBan, 9600],
      ] as const) {
        await ensureGrowthAccount(cl, u.id);
        await cl.query(
          `UPDATE "growth_accounts" SET "xp" = $2, "show_level" = true, "join_ranking" = true WHERE "user_id" = $1`,
          [u.id, String(score)],
        );
      }
      await cl.query("COMMIT");
    } finally {
      cl.release();
    }

    const snap = await rebuildRankingSnapshot("level", "all");
    createdRankRevisions.push({ board: snap.board, period: snap.period, startDay: snap.startDay });

    const before = await getPublicRankings({ board: "level", period: "all", page: 1 });
    const beforeNames = before.items.map((i) => i.displayName);
    expect(beforeNames).toContain("成长测试_rkban");
    expect(beforeNames).toContain("成长测试_rkhide");

    const rk1Row = before.items.find((i) => i.displayName === "成长测试_rk1");
    const rk2Row = before.items.find((i) => i.displayName === "成长测试_rk2");
    const rk3Row = before.items.find((i) => i.displayName === "成长测试_rk3");
    expect(rk1Row!.rank).toBe(rk2Row!.rank);
    expect(rk3Row!.rank).toBe(rk1Row!.rank + 2);

    // 实时退出/隐藏/封禁（不重建快照！）
    await updateGrowthVisibility(uHide.id, { showLevel: false, joinRanking: true });
    await migrationPool.query(`UPDATE "users" SET "status" = 'banned' WHERE "id" = $1`, [uBan.id]);

    const after = await getPublicRankings({ board: "level", period: "all", page: 1 });
    const afterNames = after.items.map((i) => i.displayName);
    expect(afterNames).not.toContain("成长测试_rkhide");
    expect(afterNames).not.toContain("成长测试_rkban");

    const afterRk1 = after.items.find((i) => i.displayName === "成长测试_rk1");
    const afterRk2 = after.items.find((i) => i.displayName === "成长测试_rk2");
    const afterRk3 = after.items.find((i) => i.displayName === "成长测试_rk3");
    expect(afterRk1!.rank).toBe(1);
    expect(afterRk2!.rank).toBe(1);
    expect(afterRk3!.rank).toBe(3);

    // 验证 getMyRank 与 getPublicRankings 实时过滤名次一致（不再返回静态快照旧名次）
    const myRk3 = await getMyRank({ userId: u3.id, board: "level", period: "all" });
    expect(myRk3.rank).toBe(afterRk3!.rank);
    const myBan = await getMyRank({ userId: uBan.id, board: "level", period: "all" });
    expect(myBan.rank).toBeNull();
    expect(myBan.joinRanking).toBe(false);
  });

  it("审查回归: restrictions 撤销/分区/重叠区间、activity 排除口令/降权/折叠、claimTask 复核用户与当日收藏", async () => {
    const u = await createTestUser("reg");
    const other = await createTestUser("reg_other");

    // 创建分类与案件
    const catRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, '回归分类', '测试用', 'Compass', '#2563eb', 99, false, 'active')
       RETURNING "id"::text`,
      [`${tag}_cat`],
    );
    const catId = catRes.rows[0]!.id;
    createdCategoryIds.push(catId);

    const caseRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "category_id", "reason", "status", "priority")
       VALUES ('user', $1, NULL, '测试制限', 'resolved', 1)
       RETURNING "id"::text`,
      [u.id],
    );
    const caseId = caseRes.rows[0]!.id;
    createdCaseIds.push(caseId);

    // 1. 已撤销全站禁言与分区禁言不拦截实签
    await migrationPool.query(
      `INSERT INTO "restrictions" ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at", "revoked_at")
       VALUES
         ($1, $2, NULL, 'mute', '2026-12-20T00:00:00Z'::timestamptz, '2026-12-30T00:00:00Z'::timestamptz, now()),
         ($1, $2, $3, 'mute', '2026-12-20T00:00:00Z'::timestamptz, '2026-12-30T00:00:00Z'::timestamptz, NULL)`,
      [u.id, caseId, catId],
    );
    const okCk = await performActualCheckIn(u.id, {
      overrideNow: new Date("2026-12-25T04:00:00Z"),
    });
    expect(okCk.already).toBe(false);

    // 2. 部分覆盖当日（仅午后 2 小时）的未撤销全站禁言必须拦补签
    await migrationPool.query(
      `INSERT INTO "restrictions" ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at", "revoked_at")
       VALUES ($1, $2, NULL, 'mute', '2026-12-23T06:00:00Z'::timestamptz, '2026-12-23T08:00:00Z'::timestamptz, NULL)`,
      [u.id, caseId],
    );
    let partialErr = "";
    try {
      await performRepairCheckIn(u.id, "2026-12-23", {
        confirm: true,
        overrideNow: new Date("2026-12-25T05:00:00Z"),
      });
    } catch (err) {
      if (isAppError(err)) partialErr = err.code;
    }
    expect(partialErr).toBe("DAY_OUT_OF_RANGE");

    // 3. activity 榜排除 activity_phrase=true / demoted=true / collapsed=true
    const tNormal = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "demoted", "published_at")
       VALUES ($1, $2, '正常主题', 'body', '<p>body</p>', 'topic', 'published', true, now())
       RETURNING "id"::text`,
      [catId, other.id],
    );
    createdTopicIds.push(tNormal.rows[0]!.id);
    await migrationPool.query(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "activity_phrase", "published_at")
       VALUES ($1, $2, 1, '口令参与', '<p>口令参与</p>', 'published', true, now())`,
      [tNormal.rows[0]!.id, other.id],
    );
    const clAct = await appPool.connect();
    try {
      await clAct.query("BEGIN");
      await ensureGrowthAccount(clAct, other.id);
      await clAct.query(
        `UPDATE "growth_accounts" SET "show_level" = true, "join_ranking" = true WHERE "user_id" = $1`,
        [other.id],
      );
      await clAct.query("COMMIT");
    } finally {
      clAct.release();
    }
    await rebuildRankingSnapshot("activity", "all");
    const actRank = await getPublicRankings({ board: "activity", period: "all", page: 1 });
    expect(actRank.items.some((i) => i.displayName === "成长测试_reg_other")).toBe(false);

    // 4. claimTask 拒绝受限用户 & save_today 仅凭历史旧收藏拒绝领取
    const tPub = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, '他人公开主题', 'body', '<p>body</p>', 'topic', 'published', now())
       RETURNING "id"::text`,
      [catId, other.id],
    );
    createdTopicIds.push(tPub.rows[0]!.id);
    await migrationPool.query(
      `INSERT INTO "bookmarks" ("user_id", "kind", "resource_id", "created_at", "updated_at")
       VALUES ($1, 'topic', $2, now() - interval '3 days', now() - interval '3 days')`,
      [u.id, tPub.rows[0]!.id],
    );
    const saveDef = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "task_definitions" WHERE "slug" = 'save_today' AND "state" = 'published' LIMIT 1`,
    );
    const nowDayRes = await migrationPool.query<{ d: string }>(`SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS d`);
    const todayStr = nowDayRes.rows[0]!.d;
    const saveInst = await migrationPool.query<{ id: string }>(
      `INSERT INTO "task_instances"
         ("user_id", "definition_id", "task_key", "period", "progress", "snapshot", "state", "expires_at")
       VALUES ($1, $2, 'save_today', $3, 1, $4::jsonb, 'claimable', now() + interval '12 hours')
       RETURNING "id"::text`,
      [
        u.id,
        saveDef.rows[0]!.id,
        todayStr,
        JSON.stringify({ slug: "save_today", title: "每日收藏", periodType: "day", event: "save_today", target: 1, xp: 1 }),
      ],
    );
    let oldSaveErr = "";
    try {
      await claimTask(u.id, saveInst.rows[0]!.id);
    } catch (err) {
      if (isAppError(err)) oldSaveErr = err.code;
    }
    expect(oldSaveErr).toBe("TASK_NOT_READY");

    // 封禁后 claimTask 拒绝 403 ACCOUNT_RESTRICTED
    await migrationPool.query(`UPDATE "users" SET "status" = 'banned' WHERE "id" = $1`, [u.id]);
    let banClaimErr = "";
    try {
      await claimTask(u.id, saveInst.rows[0]!.id);
    } catch (err) {
      if (isAppError(err)) banClaimErr = err.code;
    }
    expect(banClaimErr).toBe("ACCOUNT_RESTRICTED");
  });
});
