import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { isAppError } from "@/lib/http/errors";
import {
  assertNotMutedInCategory,
  assertPostingRateLimit,
  claimCase,
  createAppeal,
  createReport,
  decideCase,
  executeCaseLocalAction,
  executeModerationAction,
  getMyAppealById,
  listPublicRulings,
  resolveAppeal,
  transferCase,
} from "@/modules/moderation";
import {
  expireOverdueScopes,
  getModeratorWorkbench,
  inviteModerator,
  resolveTopicRequest,
  respondModeratorAppointment,
  updateModeratorScope,
} from "@/modules/moderators";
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
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

describe("M5 治理核心、任期回避与工作台 PG 集成测试 (Q033–Q036, Q074–Q075, R022–R028)", () => {
  const tag = `m5mr_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCommentIds: string[] = [];
  const createdGiveawayIds: string[] = [];
  const createdCaseIds: string[] = [];
  const createdInviteIds: string[] = [];
  const createdRequestIds: string[] = [];

  let owner!: AuthActor;
  let admin1!: AuthActor;
  let admin2!: AuthActor;
  let candidate!: AuthActor;
  let author!: AuthActor;
  let inviter!: AuthActor;
  let invitee!: AuthActor;
  let reporter1!: AuthActor;
  let reporter2!: AuthActor;
  let reporter3!: AuthActor;
  let sandboxUser!: AuthActor;
  let lowRepUser!: AuthActor;

  let catAId = "";
  let catBId = "";
  let topicAId = "";
  let commentAId = "";

  async function createUser(
    suffix: string,
    opts: {
      role?: "user" | "moderator" | "admin" | "owner";
      ageDays?: number;
      likes?: number;
      reputation?: number;
      mfa?: boolean;
      verified?: boolean;
      recentlyElevated?: boolean;
    } = {},
  ): Promise<AuthActor> {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const role = opts.role ?? "user";
    const ageDays = opts.ageDays ?? 30;
    const likes = opts.likes ?? 5;
    const rep = opts.reputation ?? 120;
    const verified = opts.verified ?? true;
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "auth_epoch", "verified_at", "sandbox_until", "received_likes", "reputation", "created_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, 'active', 0,
               CASE WHEN $5::boolean THEN now() - interval '1 day' ELSE NULL END,
               CASE WHEN $6::int >= 7 AND $7::int >= 3 THEN now() - interval '1 day' ELSE now() + interval '7 days' END,
               $7, $8,
               now() - ($6::int * interval '1 day'),
               now())
       RETURNING "id"::text`,
      [uname, email, `测试_${suffix}`, role, verified, ageDays, likes, rep],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    if (opts.mfa) {
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, 'test:sealed', 0, now())`,
        [id],
      );
    }
    return {
      id,
      role,
      status: "active",
      mfaEnabled: Boolean(opts.mfa),
      recentlyElevated: Boolean(opts.recentlyElevated),
    };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    if (!process.env.DATABASE_URL || !process.env.MIGRATION_DATABASE_URL) {
      throw new Error("缺少 DATABASE_URL / MIGRATION_DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });

    const cA = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '测试分类A', 'MessageSquareText', '#2563eb', 100, false, 'active')
       RETURNING "id"::text`,
      [`${tag}-cata`, `M5分类A_${tag}`],
    );
    const cB = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '测试分类B', 'Compass', '#059669', 101, false, 'active')
       RETURNING "id"::text`,
      [`${tag}-catb`, `M5分类B_${tag}`],
    );
    catAId = cA.rows[0]!.id;
    catBId = cB.rows[0]!.id;
    createdCategoryIds.push(catAId, catBId);

    owner = await createUser("own", { role: "owner", mfa: true, recentlyElevated: true });
    admin1 = await createUser("ad1", { role: "admin", mfa: true, recentlyElevated: true });
    admin2 = await createUser("ad2", { role: "admin", mfa: true, recentlyElevated: true });
    candidate = await createUser("mod", { role: "user", mfa: false, verified: true });
    author = await createUser("aut", { role: "user", reputation: 120 });
    inviter = await createUser("inv", { role: "user", reputation: 120 });
    invitee = await createUser("iee", { role: "user", reputation: 100 });
    reporter1 = await createUser("r1", { role: "user", reputation: 120 });
    reporter2 = await createUser("r2", { role: "user", reputation: 100 });
    reporter3 = await createUser("r3", { role: "user", reputation: 150 });
    sandboxUser = await createUser("sb", { role: "user", ageDays: 2, likes: 0, reputation: 150 });
    lowRepUser = await createUser("lr", { role: "user", ageDays: 20, likes: 5, reputation: 50 });

    // 建立邀请关系（30 日内）
    const invRow = await migrationPool.query<{ id: string }>(
      `INSERT INTO "invites" ("code_hash", "creator_id", "status", "max_uses", "used_count", "expires_at")
       VALUES ($1, $2, 'used', 1, 1, now() + interval '30 days')
       RETURNING "id"::text`,
      [`${tag}_code_hash`, inviter.id],
    );
    createdInviteIds.push(invRow.rows[0]!.id);
    await migrationPool.query(
      `INSERT INTO "redemptions" ("invite_id", "user_id", "inviter_id", "redeemed_at")
       VALUES ($1, $2, $3, now() - interval '5 days')`,
      [invRow.rows[0]!.id, invitee.id, inviter.id],
    );

    const tA = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status",
          "last_floor", "reply_count", "last_visible_floor", "published_at", "last_bump_at")
       VALUES ($1, $2, $3, '这是测试主题正文内容足够长度', '<p>这是测试主题正文内容足够长度</p>', 'discussion', 'published', 1, 1, 1, now(), now())
       RETURNING "id"::text`,
      [catAId, author.id, `M5测试主题_${tag}`],
    );
    topicAId = tA.rows[0]!.id;
    createdTopicIds.push(topicAId);

    const cmA = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 1, '疑似灌水回复正文测试', '<p>疑似灌水回复正文测试</p>', 'published', now())
       RETURNING "id"::text`,
      [topicAId, invitee.id],
    );
    commentAId = cmA.rows[0]!.id;
    createdCommentIds.push(commentAId);
  });

  afterAll(async () => {
    try {
      if (createdGiveawayIds.length > 0) {
        await migrationPool.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "entry_intents" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }
      if (createdRequestIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topic_requests" WHERE "id" = ANY($1::bigint[])`, [createdRequestIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topic_requests" WHERE "author_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "reputation_events" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "restrictions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "appeals" WHERE "appellant_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "auth_challenges" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[]) OR "request_id" LIKE $2`, [createdUserIds, `${tag}%`]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      // 删除相关 cases / reports / rulings
      const allCaseIdsRes = await migrationPool.query<{ id: string }>(
        `SELECT "id"::text FROM "cases"
         WHERE "id" = ANY($1::bigint[])
            OR "category_id" = ANY($2::bigint[])
            OR "resource_id" = ANY($3::bigint[])`,
        [createdCaseIds, createdCategoryIds, [...createdUserIds, ...createdTopicIds, ...createdCommentIds]],
      );
      const caseIds = allCaseIdsRes.rows.map((r) => r.id);
      if (caseIds.length > 0) {
        await migrationPool.query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`, [caseIds]);
        await migrationPool.query(`DELETE FROM "restrictions" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]);
        await migrationPool.query(`DELETE FROM "rulings" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]);
        await migrationPool.query(`DELETE FROM "appeals" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]);
        await migrationPool.query(`DELETE FROM "reports" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]);
        await migrationPool.query(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [caseIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "moderator_history" WHERE "actor_id" = ANY($1::bigint[]) OR "scope_id" IN (SELECT "id" FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[]))`,
          [createdUserIds],
        );
        await migrationPool.query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "redemptions" WHERE "user_id" = ANY($1::bigint[]) OR "inviter_id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      if (createdInviteIds.length > 0) {
        await migrationPool.query(`DELETE FROM "invites" WHERE "id" = ANY($1::bigint[])`, [createdInviteIds]);
      }
      if (createdCommentIds.length > 0) {
        await migrationPool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [createdCommentIds]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
    } finally {
      await migrationPool.end();
      await closeAllPools();
    }
  });

  it("Q033–Q034: 沙盒限频抛 429 RATE_LIMITED 并携 Retry-After", async () => {
    const tmp = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status")
       VALUES ($1, $2, $3, '沙盒待审主题正文测试内容', '<p>沙盒待审主题正文测试内容</p>', 'discussion', 'pending_review')
       RETURNING "id"::text`,
      [catAId, sandboxUser.id, `SB_${tag}`],
    );
    createdTopicIds.push(tmp.rows[0]!.id);

    try {
      await assertPostingRateLimit({
        client: migrationPool,
        userId: sandboxUser.id!,
        kind: "topic",
      });
      expect.unreachable("should reject sandbox topic burst");
    } catch (err) {
      expect(isAppError(err)).toBe(true);
      if (isAppError(err)) {
        expect(err.code).toBe("RATE_LIMITED");
        expect(err.status).toBe(429);
        expect(err.retryAfter).toBeGreaterThan(0);
      }
    }
  });

  it("Q035–Q036 & R028: 禁自报、三人有效举报自动折叠、并发领取租约、原裁决者申诉回避与改判逆转 + 邀请30日复核禁连坐", async () => {
    // 禁自报
    await expect(
      createReport({
        actor: invitee,
        targetType: "comment",
        targetId: commentAId,
        reason: "spam",
        requestId: `${tag}_self`,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 沙盒用户与低信誉用户不计入有效灌水票
    const rSb = await createReport({
      actor: sandboxUser,
      targetType: "comment",
      targetId: commentAId,
      reason: "spam",
      requestId: `${tag}_rsb`,
    });
    expect(rSb.eligible).toBe(false);
    expect(rSb.autoFolded).toBe(false);
    createdCaseIds.push(rSb.caseId);

    const rLr = await createReport({
      actor: lowRepUser,
      targetType: "comment",
      targetId: commentAId,
      reason: "spam",
      requestId: `${tag}_rlr`,
    });
    expect(rLr.eligible).toBe(false);
    expect(rLr.caseId).toBe(rSb.caseId); // 唯一未决案件

    // 3 名有效成员独立举报同一回复灌水
    const r1 = await createReport({ actor: reporter1, targetType: "comment", targetId: commentAId, reason: "spam", requestId: `${tag}_r1` });
    const r1Dup = await createReport({ actor: reporter1, targetType: "comment", targetId: commentAId, reason: "spam", requestId: `${tag}_r1d` });
    expect(r1Dup.duplicate).toBe(true);
    expect(r1.autoFolded).toBe(false);

    const r2 = await createReport({ actor: reporter2, targetType: "comment", targetId: commentAId, reason: "spam", requestId: `${tag}_r2` });
    expect(r2.autoFolded).toBe(false);

    const r3 = await createReport({ actor: reporter3, targetType: "comment", targetId: commentAId, reason: "spam", requestId: `${tag}_r3` });
    expect(r3.autoFolded).toBe(true);
    expect(r3.eligibleSpamCount).toBe(3);

    const caseId = r3.caseId;

    // 并发领取 15 分钟租约：仅 1 人成功
    const claimResults = await Promise.allSettled([
      claimCase({ actor: admin1, caseId, requestId: `${tag}_cl1` }),
      claimCase({ actor: admin2, caseId, requestId: `${tag}_cl2` }),
    ]);
    const succeeded = claimResults.filter((x) => x.status === "fulfilled");
    const failed = claimResults.filter((x) => x.status === "rejected");
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);

    // 确认违规（admin1 裁决）：扣被举报人 5 信誉 + 创建 30 日内邀请复核案件（不自动连坐邀请人）
    const dec = await decideCase({
      actor: admin1,
      caseId,
      decision: "confirm",
      reason: "经核实确属重复灌水行为",
      publicSummary: "某回复因重复灌水被隐藏处理。",
      requestId: `${tag}_dec1`,
    });
    expect(dec.inviteReviewCaseId).not.toBeNull();
    createdCaseIds.push(dec.inviteReviewCaseId!);

    const invCheckBefore = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [inviter.id],
    );
    expect(invCheckBefore.rows[0]!.reputation).toBe(120); // 未被自动连坐扣分

    const ieeCheckAfterDec = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [invitee.id],
    );
    expect(ieeCheckAfterDec.rows[0]!.reputation).toBe(95);

    const rulings = await listPublicRulings();
    expect(rulings.items.some((x) => x.caseId === caseId)).toBe(true);

    // 14 日内本人申诉（他人不可见）
    const appeal = await createAppeal({
      actor: invitee,
      caseId,
      statement: "这是我的真实经验回复，不存在恶意灌水情况，请求复核恢复可见性。",
      requestId: `${tag}_ap1`,
    });
    await expect(
      getMyAppealById({ actor: author, appealId: appeal.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // R028: 原裁决者 admin1 复核本人案件申诉 -> 强制 403 RECUSAL_REQUIRED
    await expect(
      resolveAppeal({
        actor: admin1,
        appealId: appeal.id,
        decision: "overturn",
        reason: "尝试自我复核应当被拒绝",
        requestId: `${tag}_ap_self`,
      }),
    ).rejects.toMatchObject({ code: "RECUSAL_REQUIRED" });

    // admin2 无冲突改判 -> 恢复回复可见性 + 补回 5 信誉
    const overturned = await resolveAppeal({
      actor: admin2,
      appealId: appeal.id,
      decision: "overturn",
      reason: "复核确认内容包含真实体验，予以改判恢复",
      requestId: `${tag}_ap_ok`,
    });
    expect(overturned.reputationRestored).toBe(true);
    expect(overturned.visibilityRestored).toBe(true);

    const ieeRestored = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [invitee.id],
    );
    expect(ieeRestored.rows[0]!.reputation).toBe(100);

    // 邀请复核案件确认协同 -> 冻结发码 14 日 & 扣 10 信誉 -> 申诉改判逆转
    await decideCase({
      actor: admin1,
      caseId: dec.inviteReviewCaseId!,
      decision: "confirm",
      reason: "经核实存在协同注册与灌水",
      requestId: `${tag}_inv_dec`,
    });
    const invPenalized = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [inviter.id],
    );
    expect(invPenalized.rows[0]!.reputation).toBe(110);

    const invAppeal = await createAppeal({
      actor: inviter,
      caseId: dec.inviteReviewCaseId!,
      statement: "我并不存在协同违规行为，请管理员复核邀请记录与证据。",
      requestId: `${tag}_inv_ap`,
    });
    await resolveAppeal({
      actor: admin2,
      appealId: invAppeal.id,
      decision: "overturn",
      reason: "复核未发现协同证据，撤销冻结与扣分",
      requestId: `${tag}_inv_ap_ok`,
    });
    const invRestored = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [inviter.id],
    );
    expect(invRestored.rows[0]!.reputation).toBe(120);
  });

  it("Q074–Q075, R022–R026: 任命二步验收、到期失效、撤一区留一区、双区 move、分区禁言与工作台", async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() - 3600_000).toISOString();
    const endsAt = new Date(now.getTime() + 90 * 86_400_000).toISOString();

    // 1. owner 邀请候选人管理 A/B 两区
    const invited = await inviteModerator({
      actor: owner,
      userId: candidate.id!,
      categoryIds: [catAId, catBId],
      permissions: ["review", "lock", "report", "move", "mute"],
      startsAt,
      endsAt,
      reason: "任命双区版主协助治理",
      requestId: `${tag}_mod_inv`,
    });
    expect(invited.scopes).toHaveLength(2);
    const scopeAId = invited.scopes.find((s) => s.categoryId === catAId)!.id;
    const scopeBId = invited.scopes.find((s) => s.categoryId === catBId)!.id;

    // R022: 未启用 MFA 拒绝接受
    await expect(
      respondModeratorAppointment({
        actor: candidate,
        scopeId: scopeAId,
        accept: true,
        requestId: `${tag}_acc_nomfa`,
      }),
    ).rejects.toMatchObject({ code: "MFA_REQUIRED" });

    // 开启 MFA 后接受两区任命
    await migrationPool.query(
      `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
       VALUES ($1, 'test:sealed', 0, now())`,
      [candidate.id],
    );
    candidate.mfaEnabled = true;

    await respondModeratorAppointment({ actor: candidate, scopeId: scopeAId, accept: true, requestId: `${tag}_acc_a` });
    await respondModeratorAppointment({ actor: candidate, scopeId: scopeBId, accept: true, requestId: `${tag}_acc_b` });
    candidate.role = "moderator";

    // 工作台可见两区
    const wb = await getModeratorWorkbench({ actor: candidate, tab: "pending" });
    expect(wb.scopes).toHaveLength(2);

    // R025: 缩减 B 区去掉 move 权限 -> 移区 A->B 拒绝且原帖不动
    await updateModeratorScope({
      actor: owner,
      scopeId: scopeBId,
      action: "reduce",
      permissions: ["review", "report"],
      reason: "收回 B 区移区权限",
      requestId: `${tag}_red_b`,
    });
    await expect(
      executeModerationAction({
        actor: candidate,
        action: "move",
        ids: [topicAId],
        versions: { [topicAId]: 1 },
        reason: "尝试跨区移帖到无权限区",
        targetCategoryId: catBId,
        requestId: `${tag}_mv_deny`,
      }),
    ).rejects.toMatchObject({ code: "SCOPE_DENIED" });

    const topicStillA = await migrationPool.query<{ category_id: string }>(
      `SELECT "category_id"::text FROM "topics" WHERE "id" = $1`,
      [topicAId],
    );
    expect(topicStillA.rows[0]!.category_id).toBe(catAId);

    // R026: 未近期二步认证执行分区禁言 -> 403 REAUTH_REQUIRED
    const cCase = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "category_id", "status", "priority")
       VALUES ('report_topic', $1, $2, 'open', 30) RETURNING "id"::text`,
      [topicAId, catAId],
    );
    const localCaseId = cCase.rows[0]!.id;
    createdCaseIds.push(localCaseId);

    await expect(
      executeCaseLocalAction({
        actor: { ...candidate, recentlyElevated: false },
        caseId: localCaseId,
        action: "mute",
        hours: 1,
        reason: "未完成近期二步验证的禁言应被拒绝",
        requestId: `${tag}_mute_noreauth`,
      }),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });

    // 开启近期二步后执行分区禁言（1h）仅限制 A 区，B 区不受影响
    candidate.recentlyElevated = true;
    await executeCaseLocalAction({
      actor: candidate,
      caseId: localCaseId,
      action: "mute",
      hours: 1,
      reason: "本区违规发言禁言一小时",
      requestId: `${tag}_mute_1h`,
    });

    // 版主不可处罚/警告其他在任管理人员（admin1）
    const adminTopicRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status",
          "last_floor", "reply_count", "last_visible_floor", "published_at", "last_bump_at")
       VALUES ($1, $2, $3, '管理员发表测试主题正文内容', '<p>管理员发表测试主题正文内容</p>', 'discussion', 'published', 0, 0, NULL, now(), now())
       RETURNING "id"::text`,
      [catAId, admin1.id, `M5管理帖_${tag}`],
    );
    createdTopicIds.push(adminTopicRes.rows[0]!.id);
    const adminCaseRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "category_id", "status", "priority")
       VALUES ('report_topic', $1, $2, 'open', 30) RETURNING "id"::text`,
      [adminTopicRes.rows[0]!.id, catAId],
    );
    createdCaseIds.push(adminCaseRes.rows[0]!.id);
    await expect(
      executeCaseLocalAction({
        actor: candidate,
        caseId: adminCaseRes.rows[0]!.id,
        action: "mute",
        hours: 1,
        reason: "尝试禁言在任管理员应当被拒绝",
        requestId: `${tag}_mute_admin_deny`,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      executeCaseLocalAction({
        actor: candidate,
        caseId: adminCaseRes.rows[0]!.id,
        action: "warn",
        reason: "尝试警告在任管理员应当被拒绝",
        requestId: `${tag}_warn_admin_deny`,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(
      assertNotMutedInCategory({ client: migrationPool, userId: author.id!, categoryId: catAId }),
    ).rejects.toMatchObject({ code: "ACCOUNT_RESTRICTED" });
    await expect(
      assertNotMutedInCategory({ client: migrationPool, userId: author.id!, categoryId: catBId }),
    ).resolves.toBeUndefined();

    // 审批楼主锁帖申请
    const trRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topic_requests" ("topic_id", "author_id", "kind", "status", "reason")
       VALUES ($1, $2, 'lock', 'submitted', '讨论已完结申请锁定主题') RETURNING "id"::text`,
      [topicAId, author.id],
    );
    createdRequestIds.push(trRes.rows[0]!.id);
    const resolvedTr = await resolveTopicRequest({
      actor: candidate,
      topicRequestId: trRes.rows[0]!.id,
      decision: "accept",
      reason: "核实讨论完结予以锁定",
      requestId: `${tag}_tr_ok`,
    });
    expect(resolvedTr.status).toBe("accepted");

    // R024: 仅撤 A 区时，B 区仍保留，role 仍为 moderator
    await updateModeratorScope({
      actor: owner,
      scopeId: scopeAId,
      action: "revoke",
      reason: "撤销 A 区版主权限保留 B 区",
      requestId: `${tag}_rev_a`,
    });
    const wbAfterRevA = await getModeratorWorkbench({ actor: candidate, tab: "pending" });
    expect(wbAfterRevA.scopes.map((s) => s.categoryId)).toEqual([catBId]);
    const userRoleCheck = await migrationPool.query<{ role: string }>(
      `SELECT "role" FROM "users" WHERE "id" = $1`,
      [candidate.id],
    );
    expect(userRoleCheck.rows[0]!.role).toBe("moderator");

    // R023: B 区任期到期 -> expireOverdueScopes 置 expired 并失效
    await migrationPool.query(
      `UPDATE "moderator_scopes" SET "ends_at" = now() - interval '1 minute' WHERE "id" = $1`,
      [scopeBId],
    );
    const exp = await expireOverdueScopes();
    expect(exp.expiredCount).toBeGreaterThanOrEqual(1);
    await expect(
      getModeratorWorkbench({ actor: candidate, tab: "pending" }),
    ).rejects.toMatchObject({ code: "SCOPE_EXPIRED" });
  });

  it("R027: 版主/管理员参抽同一场活动时处理对手评论强制 403 RECUSAL_REQUIRED", async () => {
    const ga = await migrationPool.query<{ id: string }>(
      `INSERT INTO "giveaways"
         ("owner_id", "title", "description", "entry_mode", "topic_id", "rules_snapshot", "rules_revision",
          "allow_op", "result_visibility", "official", "state", "starts_at", "closes_at", "draw_at", "max_entries", "minimum")
       VALUES ($1, $2, '测试活动说明', 'comment', $3, '{}'::jsonb, 1, false, 'masked', false, 'open',
               now() - interval '1 hour', now() + interval '1 day', now() + interval '2 days', 100, 1)
       RETURNING "id"::text`,
      [author.id, `GA_${tag}`, topicAId],
    );
    createdGiveawayIds.push(ga.rows[0]!.id);

    // admin1 发表评论并报名参加了该活动
    const ad1Cm = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 2, '管理员参与活动评论', '<p>管理员参与活动评论</p>', 'published', now())
       RETURNING "id"::text`,
      [topicAId, admin1.id],
    );
    createdCommentIds.push(ad1Cm.rows[0]!.id);
    await migrationPool.query(
      `UPDATE "topics" SET "last_floor" = 2, "reply_count" = 2, "last_visible_floor" = 2 WHERE "id" = $1`,
      [topicAId],
    );
    await migrationPool.query(
      `INSERT INTO "giveaway_entries" ("giveaway_id", "user_id", "source_comment_id", "state", "ticket", "entered_at", "accepted_at", "eligible")
       VALUES ($1, $2, $3, 'entered', $4, now(), now(), true)`,
      [ga.rows[0]!.id, admin1.id, ad1Cm.rows[0]!.id, `TKT_${tag}`],
    );

    // 针对同主题下对手评论的案件
    const cRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "cases" ("kind", "resource_id", "category_id", "status", "priority")
       VALUES ('report_comment', $1, $2, 'open', 40) RETURNING "id"::text`,
      [commentAId, catAId],
    );
    const gaCaseId = cRes.rows[0]!.id;
    createdCaseIds.push(gaCaseId);

    // admin1 处理对手评论 -> 强制回避
    await expect(
      decideCase({
        actor: admin1,
        caseId: gaCaseId,
        decision: "confirm",
        reason: "尝试裁决同场对手评论应当回避",
        requestId: `${tag}_r027_deny`,
      }),
    ).rejects.toMatchObject({ code: "RECUSAL_REQUIRED" });

    // admin1 可以移交案件
    const transferred = await transferCase({
      actor: admin1,
      caseId: gaCaseId,
      reason: "本人参与了同场活动，依法回避并移交",
      requestId: `${tag}_r027_tr`,
    });
    expect(transferred.status).toBe("open");

    // 挂载活跃活动时禁止移区
    await expect(
      executeModerationAction({
        actor: owner,
        action: "move",
        ids: [topicAId],
        versions: {},
        reason: "尝试移走活动帖应当被阻止",
        targetCategoryId: catBId,
        requestId: `${tag}_mv_ga_deny`,
      }),
    ).rejects.toMatchObject({ code: "TOPIC_ACTIVITY_CONFLICT" });

    // 待审评论经 executeModerationAction(approve) 放行时应结算评论抽奖待审意图
    const pendingCm = await migrationPool.query<{ id: string; version: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status")
       VALUES ($1, $2, NULL, '待审报名测试回复内容足够长', '<p>待审报名测试回复内容足够长</p>', 'pending_review')
       RETURNING "id"::text, "version"::text`,
      [topicAId, reporter1.id],
    );
    createdCommentIds.push(pendingCm.rows[0]!.id);
    await migrationPool.query(
      `INSERT INTO "entry_intents"
         ("giveaway_id", "comment_id", "user_id", "rules_revision", "status", "accepted_at")
       VALUES ($1, $2, $3, 1, 'pending', now())`,
      [ga.rows[0]!.id, pendingCm.rows[0]!.id, reporter1.id],
    );
    const approveRes = await executeModerationAction({
      actor: admin2,
      action: "approve",
      targetType: "comment",
      ids: [pendingCm.rows[0]!.id],
      versions: { [pendingCm.rows[0]!.id]: Number(pendingCm.rows[0]!.version) },
      reason: "审核通过待审报名评论并结算",
      requestId: `${tag}_approve_cm_entry`,
    });
    expect(approveRes.items[0]).toMatchObject({ ok: true, status: "succeeded" });
    const intentAfter = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "entry_intents" WHERE "comment_id" = $1`,
      [pendingCm.rows[0]!.id],
    );
    expect(intentAfter.rows[0]!.status).not.toBe("pending");

    // 楼主 remove 申请审批通过时应同步暂停挂载的活跃活动
    const removeReq = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topic_requests" ("topic_id", "author_id", "kind", "status", "reason")
       VALUES ($1, $2, 'remove', 'submitted', '申请移除主题同步暂停活动') RETURNING "id"::text`,
      [topicAId, author.id],
    );
    createdRequestIds.push(removeReq.rows[0]!.id);
    await resolveTopicRequest({
      actor: admin2,
      topicRequestId: removeReq.rows[0]!.id,
      decision: "accept",
      reason: "批准移除主题并暂停关联活动",
      requestId: `${tag}_tr_remove_pause`,
    });
    const gaPaused = await migrationPool.query<{ state: string }>(
      `SELECT "state" FROM "giveaways" WHERE "id" = $1`,
      [ga.rows[0]!.id],
    );
    expect(gaPaused.rows[0]!.state).toBe("paused");
  });
});
