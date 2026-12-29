import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import { hashToken } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import {
  createGiveawayDraft,
  enterGiveawayByButton,
  submitGiveaway,
} from "@/modules/giveaways";
import {
  addGiveawayStock,
  advanceExpiredAwardsAndWaitlist,
  claimAward,
  createOrRebuildCutoffSnapshot,
  declineAward,
  deliverAward,
  executeGiveawayDraw,
  getAccountGiveawayDetail,
  getAdminGiveawayDetail,
  getPublicGiveawayResultsPaged,
  listGiveawaySnapshots,
  purgeExpiredFulfilmentContacts,
  reconcileGiveawayInventory,
  retryFailedGiveawayJob,
  revealAwardCode,
  reviewGiveaway,
  reviewGiveawayEntryByCase,
  sendClaimReminders,
  viewAwardShippingAddress,
} from "@/modules/giveaway-ops";
import type { AuthActor } from "@/modules/identity/authorize";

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

describe("M5 giveaway-ops PostgreSQL 集成测试 (X016–X026, R029–R032)", () => {
  const tag = `m5go_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdGiveawayIds: string[] = [];
  const createdBadgeIds: string[] = [];
  const createdEmailHashes: string[] = [];
  const createdRecipientHashes: string[] = [];
  let savedFeaturesSetting: { existed: boolean; id?: string; value?: unknown } = { existed: false };

  let catId = "";
  let badgeSlug = "";
  let badgeId = "";
  let hostActor!: AuthActor;
  let adminHostActor!: AuthActor;
  let reviewerAdminActor!: AuthActor;
  let ownerActor!: AuthActor;

  async function createTestUser(
    suffix: string,
    opts: {
      role?: "user" | "moderator" | "admin" | "owner";
      status?: "active" | "banned" | "erased";
      level?: number;
      ageDays?: number;
      mfa?: boolean;
      recentlyElevated?: boolean;
    } = {},
  ): Promise<AuthActor & { emailKey: string }> {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const role = opts.role ?? "user";
    const status = opts.status ?? "active";
    const ageDays = opts.ageDays ?? 60;

    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "auth_epoch", "verified_at", "sandbox_until", "created_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, $5, 0,
               now() - interval '1 day',
               now() - interval '1 day',
               now() - ($6::int * interval '1 day'),
               now() - ($6::int * interval '1 day'))
       RETURNING "id"::text`,
      [uname, email, `测试${suffix}`, role, status, ageDays],
    );
    const userId = res.rows[0]!.id;
    createdUserIds.push(userId);
    createdEmailHashes.push(hashToken(`email:${email.toLowerCase()}`));
    createdRecipientHashes.push(hashToken(`recipient:${email.toLowerCase()}`));

    await migrationPool.query(
      `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "actual_total", "actual_streak", "display_streak", "longest")
       VALUES ($1, 500, $2, 0, 0, 0, 0)
       ON CONFLICT ("user_id") DO NOTHING`,
      [userId, opts.level ?? 4],
    );

    if (opts.mfa) {
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, 'test-envelope', 0, now())`,
        [userId],
      );
    }

    return {
      id: userId,
      role,
      status,
      mfaEnabled: Boolean(opts.mfa),
      recentlyElevated: opts.recentlyElevated ?? true,
      emailKey: email.toLowerCase(),
    };
  }

  async function createButtonGiveaway(opts: {
    owner: AuthActor;
    official?: boolean;
    limit?: number;
    minimum?: number;
    prizes: Array<{
      kind: "badge" | "code" | "physical";
      label: string;
      quantity: number;
      badgeSlug?: string;
    }>;
    startsOffsetMs?: number;
    closesOffsetMs?: number;
    drawOffsetMs?: number;
  }) {
    const now = Date.now();
    const startsAt = new Date(now + (opts.startsOffsetMs ?? -10 * 60 * 1000)).toISOString();
    const closesAt = new Date(now + (opts.closesOffsetMs ?? 2 * 60 * 60 * 1000)).toISOString();
    const drawAt = new Date(now + (opts.drawOffsetMs ?? 3 * 60 * 60 * 1000)).toISOString();

    const ga = await createGiveawayDraft({
      actor: opts.owner,
      official: opts.official ?? false,
      requestId: `req_cr_${crypto.randomBytes(6).toString("hex")}`,
      fields: {
        title: `集成测试活动 ${tag} ${crypto.randomBytes(2).toString("hex")}`,
        description: "用于自动化集成验证的免费社区抽奖活动，请仔细阅读规则。",
        startsAt,
        closesAt,
        drawAt,
        limit: opts.limit ?? 200,
        minimum: opts.minimum ?? 1,
        eligibility: { minLevel: 1, minAccountDays: 0 },
        prizes: opts.prizes,
        contact: "support@example.invalid",
        rulesText: "每个有效账号仅限一次免费参与，禁止作弊或小号刷票。",
        entryPolicy: {
          mode: "button",
          allowOp: false,
          resultVisibility: "masked",
        },
      },
    });
    createdGiveawayIds.push(ga.id);
    return ga;
  }

  async function ensurePhysicalPrizesEnabled(): Promise<void> {
    const existing = await migrationPool.query<{ id: string; value: unknown }>(
      `SELECT "id"::text, "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    );
    if (existing.rows[0]) {
      savedFeaturesSetting = {
        existed: true,
        id: existing.rows[0].id,
        value: existing.rows[0].value,
      };
      const val =
        existing.rows[0].value && typeof existing.rows[0].value === "object"
          ? (existing.rows[0].value as Record<string, unknown>)
          : {};
      if (val.physicalPrizes !== true || val.giveaways !== true || val.memberGiveaways !== true) {
        await migrationPool.query(
          `UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`,
          [
            existing.rows[0].id,
            JSON.stringify({
              ...val,
              giveaways: true,
              memberGiveaways: true,
              physicalPrizes: true,
            }),
          ],
        );
      }
    } else {
      savedFeaturesSetting = { existed: false };
      await migrationPool.query(
        `INSERT INTO "settings" ("config_key", "value", "state", "revision")
         VALUES ('features', '{"giveaways":true,"memberGiveaways":true,"physicalPrizes":true}'::jsonb, 'published', 1)`,
      );
    }
    clearRuntimeSettingsCache("features");
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    if (!process.env.DATABASE_URL) {
      throw new Error("缺少 DATABASE_URL，请先启动本地 PG");
    }
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }

    const migrationUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });

    await ensurePhysicalPrizesEnabled();

    const catRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '测试分区', 'MessagesSquare', '#2B5B84', 99, false, 'active')
       RETURNING "id"::text`,
      [`${tag}_cat`, `测试分类${tag}`],
    );
    catId = catRes.rows[0]!.id;
    createdCategoryIds.push(catId);

    badgeSlug = `${tag}_badge`.replaceAll("_", "-").slice(0, 40);
    const bRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "badges" ("slug", "name", "icon", "color", "priority", "system")
       VALUES ($1, 'M5测试徽章', 'Award', '#D97706', 10, false)
       RETURNING "id"::text`,
      [badgeSlug],
    );
    badgeId = bRes.rows[0]!.id;
    createdBadgeIds.push(badgeId);

    hostActor = await createTestUser("host", { role: "user", level: 4, ageDays: 60 });
    adminHostActor = await createTestUser("admh", { role: "admin", level: 4, mfa: true, recentlyElevated: true });
    reviewerAdminActor = await createTestUser("reva", { role: "admin", level: 4, mfa: true, recentlyElevated: true });
    ownerActor = await createTestUser("ownr", { role: "owner", level: 5, mfa: true, recentlyElevated: true });
  });

  afterAll(async () => {
    try {
      if (createdGiveawayIds.length > 0) {
        const awardIdsRes = await migrationPool.query<{ id: string }>(
          `SELECT "id"::text FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])`,
          [createdGiveawayIds],
        );
        const createdAwardIds = awardIdsRes.rows.map((r) => r.id);
        if (createdAwardIds.length > 0) {
          await migrationPool.query(
            `DELETE FROM "outbox" WHERE "kind" = 'award.claimed' AND "aggregate_id" = ANY($1::bigint[])`,
            [createdAwardIds],
          );
          await migrationPool.query(
            `DELETE FROM "audit" WHERE "target" = ANY($1::text[])`,
            [createdAwardIds.map((id) => `award:${id}`)],
          );
        }
        await migrationPool.query(
          `DELETE FROM "fulfilments" WHERE "award_id" IN (SELECT "id" FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[]))`,
          [createdGiveawayIds],
        );
        await migrationPool.query(`DELETE FROM "awards" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "draw_order" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "draws" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(
          `DELETE FROM "giveaway_candidates" WHERE "snapshot_id" IN (SELECT "id" FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[]))`,
          [createdGiveawayIds],
        );
        await migrationPool.query(`DELETE FROM "giveaway_snapshots" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "entry_intents" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "topic_permissions" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "kind" = 'giveaway_entry' AND "resource_id" IN (SELECT "id" FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[]))`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "kind" IN ('giveaway','fulfilment','award') AND ("resource_id" = ANY($1::bigint[]))`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "prize_units" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(
          `DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`,
          [createdGiveawayIds],
        );
        await migrationPool.query(
          `DELETE FROM "audit" WHERE "target" = ANY($1::text[])`,
          [createdGiveawayIds.map((id) => `giveaway:${id}`)],
        );
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }

      if (createdTopicIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "revisions" WHERE "comment_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`,
          [createdTopicIds],
        );
        await migrationPool.query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }

      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "reports" WHERE "reporter_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "assignee_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "action" IN ('giveaway.snapshot.create','giveaway.draw.commit','giveaway.draw.insufficient','fulfilment.contact.purge','giveaway.inventory.mismatch') AND "request_id" LIKE 'req_%'`);
        await migrationPool.query(`DELETE FROM "badge_sources" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "user_badges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "restrictions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }

      if (createdEmailHashes.length > 0) {
        await migrationPool.query(`DELETE FROM "preferences" WHERE "subject_hash" = ANY($1::text[])`, [createdEmailHashes]);
        await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "recipient_hash" = ANY($1::text[])`, [createdEmailHashes]);
      }

      if (createdRecipientHashes.length > 0) {
        await migrationPool.query(`DELETE FROM "mail_jobs" WHERE "recipient_hash" = ANY($1::text[])`, [createdRecipientHashes]);
      }

      if (createdBadgeIds.length > 0) {
        await migrationPool.query(`DELETE FROM "badges" WHERE "id" = ANY($1::bigint[])`, [createdBadgeIds]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
    } finally {
      // 严格还原 settings.features 原值，防止跨测试污染
      if (savedFeaturesSetting.existed && savedFeaturesSetting.id) {
        await migrationPool
          .query(`UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`, [
            savedFeaturesSetting.id,
            JSON.stringify(savedFeaturesSetting.value ?? {}),
          ])
          .catch(() => undefined);
      } else if (!savedFeaturesSetting.existed) {
        await migrationPool
          .query(`DELETE FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published'`)
          .catch(() => undefined);
      }
      clearRuntimeSettingsCache("features");
      await migrationPool.end().catch(() => undefined);
      await closeAllPools().catch(() => undefined);
    }
  });

  it("X016: 主办人自审普通活动返回 403 RECUSAL_REQUIRED 并写审计；数字码库存不足拒审与加密去重", async () => {
    const ga = await createButtonGiveaway({
      owner: adminHostActor,
      official: false,
      prizes: [{ kind: "code", label: "电子礼品码", quantity: 2 }],
    });

    // 1. 库存不足先提审，由无冲突管理员审核应被拒绝
    await submitGiveaway({
      actor: adminHostActor,
      giveawayId: ga.id,
      ifMatchHeader: `"${ga.version}"`,
      requestId: "req_x016_sub1",
    });

    // 2. 缺失近期二步认证的管理员审核必须拒绝 403 REAUTH_REQUIRED
    await expect(
      reviewGiveaway({
        actor: { ...reviewerAdminActor, recentlyElevated: false },
        giveawayId: ga.id,
        decision: "approve",
        reason: "未完成近期二步认证试图审核",
        requestId: "req_x016_noreauth",
      }),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });

    // 3. 主办人试图自审普通活动 -> 403 RECUSAL_REQUIRED + 写回避审计
    try {
      await reviewGiveaway({
        actor: adminHostActor,
        giveawayId: ga.id,
        decision: "approve",
        reason: "试图自审自己的活动测试",
        requestId: "req_x016_self",
      });
      expect.fail("主办人自审普通活动必须抛错");
    } catch (err) {
      expect(isAppError(err) && err.code === "RECUSAL_REQUIRED").toBe(true);
    }

    const recusalAudit = await migrationPool.query(
      `SELECT "result", "action" FROM "audit" WHERE "target" = $1 AND "action" = 'giveaway.review.recusal'`,
      [`giveaway:${ga.id}`],
    );
    expect(recusalAudit.rows.length).toBeGreaterThanOrEqual(1);
    expect(recusalAudit.rows[0]?.result).toBe("denied");

    // 3. 无冲突管理员审核但库存不足 -> VALIDATION_ERROR
    await expect(
      reviewGiveaway({
        actor: reviewerAdminActor,
        giveawayId: ga.id,
        decision: "approve",
        reason: "核对库存时发现缺码",
        requestId: "req_x016_nostock",
      }),
    ).rejects.toThrow();

    // 4. 退回后录入加密库存并重提通过
    const returned = await reviewGiveaway({
      actor: reviewerAdminActor,
      giveawayId: ga.id,
      decision: "return",
      reason: "请补全两份数字兑换码库存",
      requestId: "req_x016_ret",
    });
    expect(returned.status).toBe("rejected");

    const rawCode1 = `CODE-${tag}-1`;
    const rawCode2 = `CODE-${tag}-2`;
    await addGiveawayStock({
      actor: adminHostActor,
      giveawayId: ga.id,
      codes: [rawCode1, rawCode2],
      requestId: "req_x016_stock",
    });

    // 后台详情严禁返回 sealed_code 或明文
    const adminDetail = await getAdminGiveawayDetail({
      actor: reviewerAdminActor,
      giveawayId: ga.id,
    });
    const detailJson = JSON.stringify(adminDetail);
    expect(detailJson).not.toContain(rawCode1);
    expect(detailJson).not.toContain("sealedCode");
    expect(adminDetail.stock.stockedCodeUnits).toBe(2);

    // 数据库中 sealed_code 亦不含明文
    const dbUnit = await migrationPool.query<{ sealed_code: string }>(
      `SELECT "sealed_code" FROM "prize_units" WHERE "giveaway_id" = $1 LIMIT 1`,
      [ga.id],
    );
    expect(dbUnit.rows[0]!.sealed_code).not.toContain(rawCode1);

    // 重新提交并通过审核
    await submitGiveaway({
      actor: adminHostActor,
      giveawayId: ga.id,
      ifMatchHeader: `"${returned.version}"`,
      requestId: "req_x016_resub",
    });

    const approved = await reviewGiveaway({
      actor: reviewerAdminActor,
      giveawayId: ga.id,
      decision: "approve",
      reason: "库存完整且规则合规，批准上线",
      requestId: "req_x016_ok",
    });
    expect(approved.status).toBe("open");

    // 重复码全站去重拦截（另建草稿试图录入同一码）
    const gaDup = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      prizes: [{ kind: "code", label: "重复码测试", quantity: 1 }],
    });
    await expect(
      addGiveawayStock({
        actor: ownerActor,
        giveawayId: gaDup.id,
        codes: [rawCode1],
        requestId: "req_x016_dup",
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  });

  it("X017 & X018: 100 人竞争末位仅 1 人成功；截止瞬间拒绝且重复点击不占额外名额", async () => {
    const ga = await createButtonGiveaway({
      owner: hostActor,
      limit: 1,
      minimum: 1,
      prizes: [{ kind: "badge", label: "限量徽章", quantity: 1, badgeSlug }],
    });
    await submitGiveaway({
      actor: hostActor,
      giveawayId: ga.id,
      ifMatchHeader: `"${ga.version}"`,
      requestId: "req_x017_sub",
    });
    await reviewGiveaway({
      actor: reviewerAdminActor,
      giveawayId: ga.id,
      decision: "approve",
      reason: "审核通过，测试百人抢末位",
      requestId: "req_x017_app",
    });

    // 创建 100 名用户并发抢唯一 1 个名额
    const racers: AuthActor[] = [];
    for (let i = 0; i < 100; i += 1) {
      const u = await createTestUser(`r${i}`);
      racers.push(u);
    }

    const results = await Promise.allSettled(
      racers.map((u) =>
        enterGiveawayByButton({
          actor: u,
          giveawayId: ga.id,
          rulesRevision: 1,
          requestId: `req_race_${u.id}`,
        }),
      ),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(99);
    for (const r of rejected) {
      expect(isAppError(r.reason) && r.reason.code === "ENTRY_FULL").toBe(true);
    }

    // 同一胜出者重复点击返回同一票号不多占名额（X018）
    const winnerIdx = results.findIndex((r) => r.status === "fulfilled");
    const winnerActor = racers[winnerIdx]!;
    const firstTicket = (results[winnerIdx] as PromiseFulfilledResult<{ ticket: string }>).value.ticket;
    const retry = await enterGiveawayByButton({
      actor: winnerActor,
      giveawayId: ga.id,
      rulesRevision: 1,
      requestId: "req_x018_retry",
    });
    expect(retry.ticket).toBe(firstTicket);

    // 截止瞬间拒绝报名（now === closes_at）
    const closesRes = await migrationPool.query<{ closes_at: Date }>(
      `SELECT "closes_at" FROM "giveaways" WHERE "id" = $1`,
      [ga.id],
    );
    await expect(
      enterGiveawayByButton({
        actor: racers[(winnerIdx + 1) % 100]!,
        giveawayId: ga.id,
        rulesRevision: 1,
        requestId: "req_x018_cutoff",
        now: closesRes.rows[0]!.closes_at,
      }),
    ).rejects.toMatchObject({ code: "ENTRY_CLOSED" });
  });

  it("X019 & X020: 人数低于门槛流标返还库存并通知；人数少于奖品数按奖序发完返还余量", async () => {
    // X020: 流标
    const gaFail = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      limit: 50,
      minimum: 3,
      prizes: [{ kind: "badge", label: "流标测试徽章", quantity: 2, badgeSlug }],
    });
    await submitGiveaway({ actor: ownerActor, giveawayId: gaFail.id, ifMatchHeader: `"${gaFail.version}"`, requestId: "req_x020_sub" });
    await reviewGiveaway({ actor: reviewerAdminActor, giveawayId: gaFail.id, decision: "approve", reason: "审核通过测试流标场景", requestId: "req_x020_app" });

    const u1 = await createTestUser("fl1");
    await enterGiveawayByButton({ actor: u1, giveawayId: gaFail.id, rulesRevision: 1, requestId: "req_x020_e1" });

    const afterClose = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await createOrRebuildCutoffSnapshot({ giveawayId: gaFail.id, now: afterClose, requestId: "req_x020_snap" });
    const drawFail = await executeGiveawayDraw({ giveawayId: gaFail.id, now: afterClose, requestId: "req_x020_draw" });

    expect(drawFail.state).toBe("insufficient");
    expect(drawFail.awardedCount).toBe(0);
    expect(drawFail.returnedUnitCount).toBe(2);

    const failNotif = await migrationPool.query(
      `SELECT 1 FROM "notifications" WHERE "recipient_id" = $1 AND "event_key" = $2`,
      [u1.id, `giveaway.insufficient:${gaFail.id}:${u1.id}`],
    );
    expect(failNotif.rowCount).toBe(1);

    // X019: 人数 < 奖品总数 且 >= minimum
    const gaPartial = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      limit: 50,
      minimum: 1,
      prizes: [{ kind: "badge", label: "余量返还徽章", quantity: 4, badgeSlug }],
    });
    await submitGiveaway({ actor: ownerActor, giveawayId: gaPartial.id, ifMatchHeader: `"${gaPartial.version}"`, requestId: "req_x019_sub" });
    await reviewGiveaway({ actor: reviewerAdminActor, giveawayId: gaPartial.id, decision: "approve", reason: "审核通过测试余量返还", requestId: "req_x019_app" });

    const p1 = await createTestUser("pt1");
    const p2 = await createTestUser("pt2");
    await enterGiveawayByButton({ actor: p1, giveawayId: gaPartial.id, rulesRevision: 1, requestId: "req_x019_e1" });
    await enterGiveawayByButton({ actor: p2, giveawayId: gaPartial.id, rulesRevision: 1, requestId: "req_x019_e2" });

    await createOrRebuildCutoffSnapshot({ giveawayId: gaPartial.id, now: afterClose, requestId: "req_x019_snap" });
    const drawPartial = await executeGiveawayDraw({ giveawayId: gaPartial.id, now: afterClose, requestId: "req_x019_draw" });

    expect(drawPartial.state).toBe("committed");
    expect(drawPartial.awardedCount).toBe(2);
    expect(drawPartial.returnedUnitCount).toBe(2);

    // 每日库存对账必须 ok
    const [rec] = await reconcileGiveawayInventory({ giveawayId: gaPartial.id, now: afterClose });
    expect(rec?.ok).toBe(true);
    expect(rec?.totalUnits).toBe(4);
    expect(rec?.reserved).toBe(2);
    expect(rec?.returned).toBe(2);
  });

  it("X021 & R032: 双 worker 并发开奖只提交一批且绝不重抽；已提交开奖发起重排返回 409 DRAW_ALREADY_COMMITTED", async () => {
    const ga = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      limit: 50,
      minimum: 2,
      prizes: [{ kind: "badge", label: "并发开奖徽章", quantity: 2, badgeSlug }],
    });
    await submitGiveaway({ actor: ownerActor, giveawayId: ga.id, ifMatchHeader: `"${ga.version}"`, requestId: "req_x021_sub" });
    await reviewGiveaway({ actor: reviewerAdminActor, giveawayId: ga.id, decision: "approve", reason: "审核通过测试并发开奖", requestId: "req_x021_app" });

    const players: AuthActor[] = [];
    for (let i = 0; i < 6; i += 1) {
      const u = await createTestUser(`dw${i}`);
      players.push(u);
      await enterGiveawayByButton({ actor: u, giveawayId: ga.id, rulesRevision: 1, requestId: `req_x021_e${i}` });
    }

    const afterClose = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await createOrRebuildCutoffSnapshot({ giveawayId: ga.id, now: afterClose, requestId: "req_x021_snap" });

    // 双 worker 并发启动
    const [r1, r2] = await Promise.all([
      executeGiveawayDraw({ giveawayId: ga.id, now: afterClose, requestId: "req_x021_w1" }),
      executeGiveawayDraw({ giveawayId: ga.id, now: afterClose, requestId: "req_x021_w2" }),
    ]);
    expect(r1.drawId).toBe(r2.drawId);
    expect([r1.alreadyCommitted, r2.alreadyCommitted].sort()).toEqual([false, true]);

    // 验证重启再次调用只读不重抽
    const r3 = await executeGiveawayDraw({ giveawayId: ga.id, now: afterClose, requestId: "req_x021_restart" });
    expect(r3.alreadyCommitted).toBe(true);
    expect(r3.drawId).toBe(r1.drawId);

    // 验证管理员发起重试/重排返回 409 DRAW_ALREADY_COMMITTED (R032)
    await expect(
      retryFailedGiveawayJob({
        actor: ownerActor,
        giveawayId: ga.id,
        reason: "试图重排已经提交的开奖",
        requestId: "req_r032_retry",
        now: afterClose,
      }),
    ).rejects.toMatchObject({ code: "DRAW_ALREADY_COMMITTED" });
  });

  it("X022, X023, X024 & X026: 到期瞬间递补胜出；多奖共享候补游标跳过封禁；数字码受保护查看；停用邮件仍写站内", async () => {
    const ga = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      limit: 50,
      minimum: 2,
      prizes: [
        { kind: "code", label: "头奖兑换码", quantity: 1 },
        { kind: "code", label: "二奖兑换码", quantity: 1 },
      ],
    });
    const secretA = `WINCODE-A-${tag}`;
    const secretB = `WINCODE-B-${tag}`;
    await addGiveawayStock({
      actor: ownerActor,
      giveawayId: ga.id,
      codes: [secretA, secretB],
      requestId: "req_x023_stock",
    });
    await submitGiveaway({ actor: ownerActor, giveawayId: ga.id, ifMatchHeader: `"${ga.version}"`, requestId: "req_x023_sub" });
    await reviewGiveaway({ actor: reviewerAdminActor, giveawayId: ga.id, decision: "approve", reason: "审核通过测试领奖递补", requestId: "req_x023_app" });

    // 4 名参与者：2 名首轮中奖 + 1 名封禁候补（会被跳过） + 1 名有效候补
    const users = await Promise.all([
      createTestUser("c0"),
      createTestUser("c1"),
      createTestUser("c2"),
      createTestUser("c3"),
    ]);
    for (const u of users) {
      await enterGiveawayByButton({ actor: u, giveawayId: ga.id, rulesRevision: 1, requestId: `req_x023_e_${u.id}` });
    }

    const drawTime = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await createOrRebuildCutoffSnapshot({ giveawayId: ga.id, now: drawTime, requestId: "req_x023_snap" });
    await executeGiveawayDraw({ giveawayId: ga.id, now: drawTime, requestId: "req_x023_draw" });

    // 将排列第 3 位候补设为封禁，确保仅剩 1 名有效候补（第 4 位）
    const orderRes = await migrationPool.query<{ position: number; user_id: string }>(
      `SELECT do1."position", ge."user_id"::text
       FROM "draw_order" do1
       INNER JOIN "giveaway_entries" ge ON ge."id" = do1."entry_id"
       WHERE do1."giveaway_id" = $1
       ORDER BY do1."position" ASC`,
      [ga.id],
    );
    const bannedWaitUserId = orderRes.rows[2]!.user_id;
    const validWaitUserId = orderRes.rows[3]!.user_id;
    await migrationPool.query(`UPDATE "users" SET "status" = 'banned' WHERE "id" = $1`, [bannedWaitUserId]);

    const firstAwardsRes = await migrationPool.query<{ id: string; user_id: string; expires_at: Date }>(
      `SELECT a."id"::text, ge."user_id"::text, a."expires_at"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       WHERE a."giveaway_id" = $1
       ORDER BY a."id" ASC`,
      [ga.id],
    );
    const award1 = firstAwardsRes.rows[0]!;
    const award1Owner = users.find((u) => u.id === award1.user_id)!;
    const award2 = firstAwardsRes.rows[1]!;

    // X026: award1Owner 停用可选邮件(users.mail_prefs.giveaway = 'off')仍写站内催领且不写 mail_jobs；
    //       award2Owner 开启可选邮件(users.mail_prefs.giveaway = 'instant')正确入队 queued + award_reminder + sealed_payload
    const award2Owner = users.find((u) => u.id === award2.user_id)!;
    await migrationPool.query(
      `UPDATE "users" SET "mail_prefs" = '{"giveaway":"off"}'::jsonb WHERE "id" = $1`,
      [award1Owner.id],
    );
    await migrationPool.query(
      `UPDATE "users" SET "mail_prefs" = '{"giveaway":"instant"}'::jsonb WHERE "id" = $1`,
      [award2Owner.id],
    );
    const beforeExpire24h = new Date(award1.expires_at.getTime() - 12 * 60 * 60 * 1000);
    const rem = await sendClaimReminders({ now: beforeExpire24h });
    expect(rem.sentInApp).toBeGreaterThanOrEqual(2);

    const optOutMailCount = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "mail_jobs" WHERE "event_key" = $1`,
      [`award.claim_reminder:${award1.id}`],
    );
    expect(Number(optOutMailCount.rows[0]!.cnt)).toBe(0);

    const optInMailRow = await migrationPool.query<{
      template: string;
      status: string;
      has_payload: boolean;
    }>(
      `SELECT "template", "status", ("sealed_payload" IS NOT NULL) AS has_payload
       FROM "mail_jobs"
       WHERE "event_key" = $1`,
      [`award.claim_reminder:${award2.id}`],
    );
    expect(optInMailRow.rows[0]).toEqual({
      template: "award_reminder",
      status: "queued",
      has_payload: true,
    });

    // X022: 到期瞬间（now === expires_at）领奖必须失败 409 AWARD_EXPIRED
    await expect(
      claimAward({
        actor: award1Owner,
        awardId: award1.id,
        requestId: "req_x022_exact",
        now: award1.expires_at,
      }),
    ).rejects.toMatchObject({ code: "AWARD_EXPIRED" });

    // X023: 两份奖品同时到期空缺，共用游标跳过封禁候补，仅 1 名有效候补只能补 1 份，另一份 returned
    const adv = await advanceExpiredAwardsAndWaitlist({
      giveawayId: ga.id,
      now: award1.expires_at,
    });
    expect(adv.expiredCount).toBe(2);
    expect(adv.reofferedCount).toBe(1);
    expect(adv.unclaimedCount).toBe(1);

    const reofferedRes = await migrationPool.query<{ id: string; user_id: string; round: number; expires_at: Date }>(
      `SELECT a."id"::text, ge."user_id"::text, a."round", a."expires_at"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       WHERE a."giveaway_id" = $1 AND a."status" = 'offered'`,
      [ga.id],
    );
    expect(reofferedRes.rows).toHaveLength(1);
    expect(reofferedRes.rows[0]!.user_id).toBe(validWaitUserId);
    expect(reofferedRes.rows[0]!.round).toBe(2);

    // X024: 非中奖者越权调用 claimAward 必须拒绝 NOT_FOUND；有效候补领奖幂等并查看兑换码；重复查看返回同一码；他人拒绝；审计零明文
    const validWaitActor = users.find((u) => u.id === validWaitUserId)!;
    const newAwardId = reofferedRes.rows[0]!.id;
    const claimNow = new Date(award1.expires_at.getTime() + 1000);

    await expect(
      claimAward({
        actor: award1Owner,
        awardId: newAwardId,
        requestId: "req_x024_claim_other",
        now: claimNow,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const claimed = await claimAward({
      actor: validWaitActor,
      awardId: newAwardId,
      requestId: "req_x024_claim",
      now: claimNow,
    });
    expect(claimed.status).toBe("claimed");

    const claimedIdem = await claimAward({
      actor: validWaitActor,
      awardId: newAwardId,
      requestId: "req_x024_claim_idem",
      now: new Date(claimNow.getTime() + 1000),
    });
    expect(claimedIdem.id).toBe(newAwardId);
    expect(claimedIdem.status).toBe("claimed");

    const reveal1 = await revealAwardCode({ actor: validWaitActor, awardId: newAwardId, requestId: "req_x024_rev1" });
    const reveal2 = await revealAwardCode({ actor: validWaitActor, awardId: newAwardId, requestId: "req_x024_rev2" });
    expect(reveal1.code).toBe(reveal2.code);
    expect([secretA, secretB]).toContain(reveal1.code);

    // 他人查看必须被拒绝
    await expect(
      revealAwardCode({ actor: award1Owner, awardId: newAwardId, requestId: "req_x024_other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 审计零明文
    const revAudits = await migrationPool.query<{ masked_diff: unknown; reason: string }>(
      `SELECT "masked_diff", "reason" FROM "audit" WHERE "target" = $1`,
      [`award:${newAwardId}`],
    );
    expect(JSON.stringify(revAudits.rows)).not.toContain(reveal1.code);

    // X026: 已领奖不再发送催领提醒
    const remAfterClaim = await sendClaimReminders({
      now: new Date(reofferedRes.rows[0]!.expires_at.getTime() - 10 * 60 * 60 * 1000),
    });
    const claimedNotif = await migrationPool.query(
      `SELECT 1 FROM "notifications" WHERE "event_key" = $1`,
      [`award.claim_reminder:${newAwardId}`],
    );
    expect(claimedNotif.rowCount).toBe(0);
    expect(remAfterClaim.sentInApp).toBe(0);

    // 对账：1 份已领 + 1 份返还 = 2 总份数
    const [rec] = await reconcileGiveawayInventory({ giveawayId: ga.id });
    expect(rec?.ok).toBe(true);
    expect(rec?.claimed).toBe(1);
    expect(rec?.returned).toBe(1);
    // 确认 award2 亦确实处于 expired 历史态
    const a2Check = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "awards" WHERE "id" = $1`,
      [award2.id],
    );
    expect(a2Check.rows[0]?.status).toBe("expired");
  });

  it("X025 & 徽章授奖: 实物收件地址加密、owner 近期二步查看并审计、发货后 30 日自动清理", async () => {
    const ga = await createButtonGiveaway({
      owner: ownerActor,
      official: true,
      limit: 20,
      minimum: 1,
      prizes: [
        { kind: "physical", label: "限量纪念卫衣", quantity: 1 },
        { kind: "badge", label: "附赠徽章", quantity: 1, badgeSlug },
      ],
    });
    await submitGiveaway({ actor: ownerActor, giveawayId: ga.id, ifMatchHeader: `"${ga.version}"`, requestId: "req_x025_sub" });
    await reviewGiveaway({ actor: reviewerAdminActor, giveawayId: ga.id, decision: "approve", reason: "审核通过测试实物履约", requestId: "req_x025_app" });

    const w1 = await createTestUser("ph1");
    const w2 = await createTestUser("ph2");
    await enterGiveawayByButton({ actor: w1, giveawayId: ga.id, rulesRevision: 1, requestId: "req_x025_e1" });
    await enterGiveawayByButton({ actor: w2, giveawayId: ga.id, rulesRevision: 1, requestId: "req_x025_e2" });

    const drawTime = new Date(Date.now() + 3 * 60 * 60 * 1000);
    await createOrRebuildCutoffSnapshot({ giveawayId: ga.id, now: drawTime, requestId: "req_x025_snap" });
    await executeGiveawayDraw({ giveawayId: ga.id, now: drawTime, requestId: "req_x025_draw" });

    const awardsRes = await migrationPool.query<{ id: string; user_id: string; kind: string }>(
      `SELECT a."id"::text, ge."user_id"::text, pu."kind"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
       WHERE a."giveaway_id" = $1`,
      [ga.id],
    );
    const physAward = awardsRes.rows.find((r) => r.kind === "physical")!;
    const badgeAward = awardsRes.rows.find((r) => r.kind === "badge")!;
    const physWinner = physAward.user_id === w1.id ? w1 : w2;
    const badgeWinner = badgeAward.user_id === w1.id ? w1 : w2;

    // 非中奖者调用 claimAward（badge）必须拒绝 NOT_FOUND
    await expect(
      claimAward({
        actor: physWinner,
        awardId: badgeAward.id,
        requestId: "req_badge_claim_other",
        now: new Date(drawTime.getTime() + 500),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // 徽章领奖直达 delivered 并幂等写入 badge_sources
    const badgeRes = await claimAward({
      actor: badgeWinner,
      awardId: badgeAward.id,
      requestId: "req_badge_claim",
      now: new Date(drawTime.getTime() + 1000),
    });
    expect(badgeRes.status).toBe("delivered");
    const bsRes = await migrationPool.query(
      `SELECT 1 FROM "badge_sources" WHERE "user_id" = $1 AND "badge_id" = $2 AND "source_key" = $3`,
      [badgeWinner.id, badgeId, `giveaway:${ga.id}:award:${badgeAward.id}`],
    );
    expect(bsRes.rowCount).toBe(1);

    // 徽章重复调用 claimAward 幂等返回且不重复授徽章（badge_sources 仍为 1 行）
    const badgeResIdem = await claimAward({
      actor: badgeWinner,
      awardId: badgeAward.id,
      requestId: "req_badge_claim_idem",
      now: new Date(drawTime.getTime() + 1200),
    });
    expect(badgeResIdem.id).toBe(badgeAward.id);
    expect(badgeResIdem.status).toBe("delivered");
    const bsResAfterIdem = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "badge_sources" WHERE "user_id" = $1 AND "badge_id" = $2 AND "source_key" = $3`,
      [badgeWinner.id, badgeId, `giveaway:${ga.id}:award:${badgeAward.id}`],
    );
    expect(Number(bsResAfterIdem.rows[0]!.cnt)).toBe(1);

    // 实物领奖提交地址加密保存；非中奖者调用 claimAward 拒绝 NOT_FOUND
    const secretAddress = {
      recipient: "李四测试",
      phone: "13911112222",
      region: "北京市海淀区",
      postalCode: "100080",
      addressLine: "中关村大街 88 号",
    };
    await expect(
      claimAward({
        actor: badgeWinner,
        awardId: physAward.id,
        address: secretAddress,
        requestId: "req_x025_claim_other",
        now: new Date(drawTime.getTime() + 1500),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const physClaimed = await claimAward({
      actor: physWinner,
      awardId: physAward.id,
      address: secretAddress,
      requestId: "req_x025_claim",
      now: new Date(drawTime.getTime() + 2000),
    });
    expect(physClaimed.status).toBe("claimed");

    // 实物重复调用 claimAward 幂等返回 claimed
    const physClaimedIdem = await claimAward({
      actor: physWinner,
      awardId: physAward.id,
      address: secretAddress,
      requestId: "req_x025_claim_idem",
      now: new Date(drawTime.getTime() + 2500),
    });
    expect(physClaimedIdem.id).toBe(physAward.id);
    expect(physClaimedIdem.status).toBe("claimed");

    const dbFul = await migrationPool.query<{ sealed_contact: string }>(
      `SELECT "sealed_contact" FROM "fulfilments" WHERE "award_id" = $1`,
      [physAward.id],
    );
    expect(dbFul.rows[0]!.sealed_contact).not.toContain("13911112222");

    // 非 owner 管理员查看收件地址应被拒绝
    await expect(
      viewAwardShippingAddress({
        actor: reviewerAdminActor,
        awardId: physAward.id,
        reason: "尝试越权查看收件地址",
        requestId: "req_x025_deny",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // owner 近期二步按需查看并写审计（审计零明文）
    const viewed = await viewAwardShippingAddress({
      actor: ownerActor,
      awardId: physAward.id,
      reason: "安排顺丰发货核对地址",
      requestId: "req_x025_view",
    });
    expect(viewed.address).toEqual(secretAddress);

    // 登记发货 -> 全部终态自动推进活动 closed 并设定 purge_at = +30d
    const deliveredAt = new Date(drawTime.getTime() + 5000);
    const deliv = await deliverAward({
      actor: ownerActor,
      awardId: physAward.id,
      payload: { carrier: "SF", tracking: "SF1234567890" },
      reason: "已通过顺丰寄出奖品",
      requestId: "req_x025_deliver",
      now: deliveredAt,
    });
    expect(deliv.status).toBe("delivered");

    // 本人个人页可见物流单号
    const accDetail = await getAccountGiveawayDetail({
      actor: physWinner,
      giveawayId: ga.id,
    });
    expect(accDetail.award?.trackingNumber).toBe("SF1234567890");

    // 29 天时不清理
    const day29 = new Date(deliveredAt.getTime() + 29 * 24 * 60 * 60 * 1000);
    const notYet = await purgeExpiredFulfilmentContacts({ now: day29 });
    expect(notYet.purgedCount).toBe(0);

    // 满 30 天无争议自动清理收件资料
    const day31 = new Date(deliveredAt.getTime() + 31 * 24 * 60 * 60 * 1000);
    const purged = await purgeExpiredFulfilmentContacts({ now: day31 });
    expect(purged.purgedCount).toBeGreaterThanOrEqual(1);

    const afterPurge = await migrationPool.query<{ sealed_contact: string | null; status: string }>(
      `SELECT "sealed_contact", "status" FROM "fulfilments" WHERE "award_id" = $1`,
      [physAward.id],
    );
    expect(afterPurge.rows[0]!.sealed_contact).toBeNull();
    expect(afterPurge.rows[0]!.status).toBe("purged");

    // 确认 decline 接口路径存在且对已交付奖项拒绝放弃
    await expect(
      declineAward({ actor: physWinner, awardId: physAward.id, confirm: true, requestId: "req_dec_done" }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  });

  it("R029, R030 & R031: 截止前失效排除不选旧楼；截止后撤回 worker 延迟仍保留截止资格；临时折叠挂复核；案件复核生成新快照", async () => {
    // 建主题与评论模式活动
    const topicAuthor = await createTestUser("ta");
    const tRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status")
       VALUES ($1, $2, 'M5评论快照测试主题', '正文内容', '<p>正文内容</p>', 'discussion', 'published')
       RETURNING "id"::text`,
      [catId, topicAuthor.id],
    );
    const topicId = tRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    const now = Date.now();
    const startsAt = new Date(now - 60 * 60 * 1000);
    const closesAt = new Date(now + 2 * 60 * 60 * 1000);
    const drawAt = new Date(now + 3 * 60 * 60 * 1000);

    const gaRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "giveaways"
         ("owner_id", "reviewer_id", "topic_id", "official", "entry_mode", "allow_op",
          "result_visibility", "title", "description", "starts_at", "closes_at", "draw_at",
          "rules_revision", "rules_snapshot", "max_entries", "minimum", "state")
       VALUES ($1, $2, $3, false, 'comment', false, 'public_floor',
               'R029-R031 快照测试', '测试评论快照与复核机制', $4, $5, $6, 1, $7::jsonb, 50, 1, 'open')
       RETURNING "id"::text`,
      [
        adminHostActor.id,
        reviewerAdminActor.id,
        topicId,
        startsAt,
        closesAt,
        drawAt,
        JSON.stringify({
          prizes: [{ kind: "badge", label: "快照徽章", quantity: 2, badgeSlug }],
          entryPolicy: { mode: "comment", minChars: 5, allowOp: false, resultVisibility: "public_floor" },
          eligibility: { minLevel: 1, minAccountDays: 0 },
        }),
      ],
    );
    const gaId = gaRes.rows[0]!.id;
    createdGiveawayIds.push(gaId);

    await migrationPool.query(
      `INSERT INTO "prize_units" ("giveaway_id", "ordinal", "kind", "label", "badge_id", "state")
       VALUES ($1, 1, 'badge', '快照徽章', $2, 'stock'),
              ($1, 2, 'badge', '快照徽章', $2, 'stock')`,
      [gaId, badgeId],
    );

    const uBefore = await createTestUser("rb1");
    const uAfter = await createTestUser("ra1");
    const uFold = await createTestUser("rf1");

    // 创建 3 条评论与对应报名记录
    const mkCommentAndEntry = async (user: AuthActor, floor: number, status: string, collapsed = false) => {
      const cRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "collapsed")
         VALUES ($1, $2, $3, '这是一条合规的测试回复内容', '<p>这是一条合规的测试回复内容</p>', $4, $5)
         RETURNING "id"::text`,
        [topicId, user.id, floor, status, collapsed],
      );
      const commentId = cRes.rows[0]!.id;
      const eRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO "giveaway_entries"
           ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
            "entered_at", "rules_revision", "accepted_at", "state", "eligible")
         VALUES ($1, $2, $3, $4, 1, $5, 1, $5, 'entered', true)
         RETURNING "id"::text`,
        [gaId, user.id, `T-SNAP-${floor}-${tag.slice(-3)}`, commentId, new Date(now - 30 * 60 * 1000)],
      );
      return { commentId, entryId: eRes.rows[0]!.id };
    };

    const recBefore = await mkCommentAndEntry(uBefore, 1, "deleted");
    const recAfter = await mkCommentAndEntry(uAfter, 2, "withdrawn");
    const recFold = await mkCommentAndEntry(uFold, 3, "published", true);

    // 写入时间轴事件：
    // - uBefore: 截止前 entered，随后截止前 deleted/ineligible（R029：必须排除）
    await migrationPool.query(
      `INSERT INTO "entry_events" ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "occurred_at")
       VALUES
         ($1, $2, $3, 1, $4, 'entered', $5),
         ($1, $2, $3, 2, $6, 'ineligible', $7)`,
      [
        gaId, uBefore.id, recBefore.commentId,
        `ev_rb_in_${tag}`, new Date(closesAt.getTime() - 60 * 60 * 1000),
        `ev_rb_out_${tag}`, new Date(closesAt.getTime() - 10 * 60 * 1000),
      ],
    );
    // - uAfter: 截止前 entered，截止**后**才撤回（R030：worker 延迟冻结仍保留资格）
    await migrationPool.query(
      `INSERT INTO "entry_events" ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "occurred_at")
       VALUES
         ($1, $2, $3, 1, $4, 'entered', $5),
         ($1, $2, $3, 2, $6, 'withdrawn', $7)`,
      [
        gaId, uAfter.id, recAfter.commentId,
        `ev_ra_in_${tag}`, new Date(closesAt.getTime() - 50 * 60 * 1000),
        `ev_ra_out_${tag}`, new Date(closesAt.getTime() + 5 * 60 * 1000),
      ],
    );
    // - uFold: 截止前 entered，但来源评论被临时折叠（R031：挂复核并暂停开奖）
    await migrationPool.query(
      `INSERT INTO "entry_events" ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "occurred_at")
       VALUES ($1, $2, $3, 1, $4, 'entered', $5)`,
      [gaId, uFold.id, recFold.commentId, `ev_rf_in_${tag}`, new Date(closesAt.getTime() - 40 * 60 * 1000)],
    );

    const workerTime = new Date(closesAt.getTime() + 20 * 60 * 1000);
    const snap1 = await createOrRebuildCutoffSnapshot({ giveawayId: gaId, now: workerTime, requestId: "req_r030_snap" });

    // R031: 存在临时折叠评论时必须挂复核、暂停开奖
    expect(snap1.pausedForReview).toBe(true);
    expect(snap1.pendingReviewCount).toBe(1);
    // R029 + R030: 候选集合包含 uAfter 与 uFold，排除 uBefore
    expect(snap1.candidateCount).toBe(2);

    const cands1 = await migrationPool.query<{ entry_id: string }>(
      `SELECT "entry_id"::text FROM "giveaway_candidates" WHERE "snapshot_id" = $1`,
      [snap1.snapshotId],
    );
    const candIds1 = cands1.rows.map((r) => r.entry_id);
    expect(candIds1).not.toContain(recBefore.entryId);
    expect(candIds1).toContain(recAfter.entryId);
    expect(candIds1).toContain(recFold.entryId);

    // 取消折叠并创建未决复核案件，通过 /review-entry 排除 uFold 并生成新快照版本 v2
    await migrationPool.query(`UPDATE "comments" SET "collapsed" = false WHERE "id" = $1`, [recFold.commentId]);
    const caseRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "status", "priority")
       VALUES ('giveaway_entry', $1, 'open', 5)
       RETURNING "id"::text`,
      [recFold.entryId],
    );
    const caseId = caseRes.rows[0]!.id;

    // 真实 role='admin' 的主办人（利益相关）尝试复核必须 403 RECUSAL_REQUIRED 并写审计
    await expect(
      reviewGiveawayEntryByCase({
        actor: adminHostActor,
        giveawayId: gaId,
        caseId,
        decision: "exclude",
        reason: "试图以主办人身份排除",
        requestId: "req_r031_recusal",
        now: workerTime,
      }),
    ).rejects.toMatchObject({ code: "RECUSAL_REQUIRED" });

    const recEntryAudit = await migrationPool.query<{ result: string }>(
      `SELECT "result" FROM "audit" WHERE "target" = $1 AND "action" = 'giveaway.review_entry.recusal'`,
      [`giveaway:${gaId}`],
    );
    expect(recEntryAudit.rows[0]?.result).toBe("denied");

    // 无冲突管理员基于案件复核排除
    const revOut = await reviewGiveawayEntryByCase({
      actor: reviewerAdminActor,
      giveawayId: gaId,
      caseId,
      decision: "exclude",
      reason: "核实该条回复违反社区规则予以剔除",
      requestId: "req_r031_ok",
      now: workerTime,
    });
    expect(revOut.snapshotRevision).toBe(2);
    expect(revOut.candidateCount).toBe(1);

    const snaps = await listGiveawaySnapshots({ actor: reviewerAdminActor, giveawayId: gaId });
    expect(snaps.total).toBe(2);
    expect(snaps.items.filter((s) => s.status === "active")).toHaveLength(1);

    // 恢复活动并开奖，核验公开结果不泄漏已撤回旧楼
    await reviewGiveaway({
      actor: reviewerAdminActor,
      giveawayId: gaId,
      decision: "resume",
      reason: "复核案件已结案，恢复进入冻结开奖",
      requestId: "req_r031_resume",
      now: workerTime,
    });
    const drawn = await executeGiveawayDraw({ giveawayId: gaId, now: workerTime, requestId: "req_r030_draw" });
    expect(drawn.awardedCount).toBe(1);
    expect(drawn.returnedUnitCount).toBe(1);

    const pubResults = await getPublicGiveawayResultsPaged({ giveawayId: gaId });
    expect(pubResults.items).toHaveLength(1);
    expect(pubResults.items[0]!.maskedName).toBe("原回复不可用");
    expect(pubResults.items[0]!.sourceUrl).toBeUndefined();
  });
});
