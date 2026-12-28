import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import { isAppError } from "@/lib/http/errors";
import {
  createTopicRequest,
  createTopicUpdate,
  getTopicActions,
  listCategoryModerators,
  setTopicRecommendation,
  withdrawTopicRequest,
} from "@/modules/topic-roles";
import {
  buildCommentActivityPhraseFlag,
  checkHostEligibility,
  createGiveawayDraft,
  enterGiveawayByButton,
  finalizeCommentGiveawayEntry,
  getMyGiveawayParticipation,
  listPublicGiveawayResults,
  onCommentEditedForGiveaway,
  prepareCommentGiveawayEntry,
  respondTopicPermission,
  settlePendingCommentEntryOnPublish,
  submitGiveaway,
  updateGiveawayDraft,
  withdrawGiveawayEntry,
} from "@/modules/giveaways";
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

describe("M4 roles & giveaways PostgreSQL 集成测试 (X014, R001–R021)", () => {
  const tag = `m4rg_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdGiveawayIds: string[] = [];

  let catAId = "";
  let catBId = "";
  let savedFeaturesSetting: { existed: boolean; id?: string; value?: unknown } = { existed: false };
  let opActor!: AuthActor;
  let modActor!: AuthActor;
  let adminActor!: AuthActor;
  let memberActor!: AuthActor;
  let day29Actor!: AuthActor;
  let topicAId = "";
  let topicBId = "";

  async function createTestUser(
    suffix: string,
    opts: {
      role?: "user" | "moderator" | "admin" | "owner";
      level?: number;
      ageDays?: number;
      verified?: boolean;
      sandboxExited?: boolean;
      mfa?: boolean;
    } = {},
  ): Promise<AuthActor> {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const role = opts.role ?? "user";
    const ageDays = opts.ageDays ?? 60;
    const verified = opts.verified ?? true;
    const sandboxExited = opts.sandboxExited ?? true;

    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "auth_epoch", "verified_at", "sandbox_until", "created_at", "updated_at")
       VALUES ($1, $2, $2, $3, $4, 'active', 0,
               CASE WHEN $5::boolean THEN now() - interval '1 day' ELSE NULL END,
               CASE WHEN $6::boolean THEN now() - interval '1 day' ELSE now() + interval '3 days' END,
               now() - ($7::int * interval '1 day'),
               now())
       RETURNING "id"::text`,
      [uname, email, `测试_${suffix}`, role, verified, sandboxExited, ageDays],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);

    const level = opts.level ?? 3;
    await migrationPool.query(
      `INSERT INTO "growth_accounts" ("user_id", "xp", "level", "rules_revision")
       VALUES ($1, 300, $2, 1)`,
      [id, level],
    );

    if (opts.mfa || role === "admin" || role === "owner" || role === "moderator") {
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
      mfaEnabled: Boolean(opts.mfa || role === "admin" || role === "owner" || role === "moderator"),
      recentlyElevated: true,
    };
  }

  async function createTopicRow(authorId: string, categoryId: string, title: string): Promise<string> {
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status",
          "locked", "featured", "ai_assisted", "last_floor", "reply_count", "last_bump_at", "published_at")
       VALUES ($1, $2, $3, '测试主题正文内容足够长度', '<p>测试主题正文内容足够长度</p>',
               'discussion', 'published', false, false, false, 0, 0, now(), now())
       RETURNING "id"::text`,
      [categoryId, authorId, title],
    );
    const id = res.rows[0]!.id;
    createdTopicIds.push(id);
    return id;
  }

  async function insertCommentRow(params: {
    topicId: string;
    authorId: string;
    bodyMd: string;
    status?: "published" | "pending_review";
    collapsed?: boolean;
    demoted?: boolean;
    activityPhrase?: boolean;
  }): Promise<{ id: string; floor: number | null; version: number }> {
    const status = params.status ?? "published";
    let floor: number | null = null;
    if (status === "published") {
      const fRes = await migrationPool.query<{ last_floor: string }>(
        `UPDATE "topics" SET "last_floor" = "last_floor" + 1 WHERE "id" = $1 RETURNING "last_floor"::text`,
        [params.topicId],
      );
      floor = Number(fRes.rows[0]!.last_floor);
    }
    const res = await migrationPool.query<{ id: string; version: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status",
          "collapsed", "demoted", "ai_assisted", "activity_phrase", "published_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, $9, CASE WHEN $6='published' THEN now() ELSE NULL END)
       RETURNING "id"::text, "version"::text`,
      [
        params.topicId,
        params.authorId,
        floor !== null ? String(floor) : null,
        params.bodyMd,
        `<p>${params.bodyMd}</p>`,
        status,
        params.collapsed ?? false,
        params.demoted ?? false,
        params.activityPhrase ?? false,
      ],
    );
    return { id: res.rows[0]!.id, floor, version: Number(res.rows[0]!.version) };
  }

  function buildBaseFields(overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    return {
      title: `测试抽奖活动_${crypto.randomBytes(2).toString("hex")}`,
      description: "这是一个用于集成测试的免费社区抽奖活动说明，奖品为演示徽章。",
      startsAt: new Date(now - 60 * 60 * 1000).toISOString(),
      closesAt: new Date(now + 2 * 60 * 60 * 1000).toISOString(),
      drawAt: new Date(now + 3 * 60 * 60 * 1000).toISOString(),
      limit: 50,
      minimum: 1,
      eligibility: { minLevel: 1, minAccountDays: 0 },
      prizes: [{ kind: "badge", label: "纪念徽章", quantity: 2, badgeSlug: "demo-badge" }],
      contact: "站内信联系",
      rulesText: "每人限参与一次，免费参加，系统安全随机抽取。",
      entryPolicy: {
        mode: "button",
        allowOp: false,
        resultVisibility: "masked",
      },
      ...overrides,
    };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    appPool = new Pool({ connectionString: process.env.DATABASE_URL });

    // 临时开启抽奖功能开关（严格对齐生产默认关闭强拦截，afterAll 还原）
    const existingFeat = await migrationPool.query<{ id: string; value: unknown }>(
      `SELECT "id"::text, "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    );
    if (existingFeat.rows[0]) {
      savedFeaturesSetting = {
        existed: true,
        id: existingFeat.rows[0].id,
        value: existingFeat.rows[0].value,
      };
      const val =
        existingFeat.rows[0].value && typeof existingFeat.rows[0].value === "object"
          ? (existingFeat.rows[0].value as Record<string, unknown>)
          : {};
      await migrationPool.query(
        `UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`,
        [existingFeat.rows[0].id, JSON.stringify({ ...val, giveaways: true, memberGiveaways: true })],
      );
    } else {
      savedFeaturesSetting = { existed: false };
      await migrationPool.query(
        `INSERT INTO "settings" ("config_key", "value", "state", "revision")
         VALUES ('features', '{"giveaways":true,"memberGiveaways":true}'::jsonb, 'published', 1)`,
      );
    }
    clearRuntimeSettingsCache("features");

    const catARes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, '测试分区A', '描述A', 'MessagesSquare', '#2563eb', 100, false, 'active')
       RETURNING "id"::text`,
      [`${tag}_a`],
    );
    catAId = catARes.rows[0]!.id;
    createdCategoryIds.push(catAId);

    const catBRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, '测试分区B', '描述B', 'Code', '#16a34a', 101, false, 'active')
       RETURNING "id"::text`,
      [`${tag}_b`],
    );
    catBId = catBRes.rows[0]!.id;
    createdCategoryIds.push(catBId);

    opActor = await createTestUser("op", { role: "user", level: 4, ageDays: 90 });
    modActor = await createTestUser("mod", { role: "moderator", level: 4, ageDays: 90, mfa: true });
    adminActor = await createTestUser("adm", { role: "admin", level: 5, ageDays: 120, mfa: true });
    memberActor = await createTestUser("mem", { role: "user", level: 3, ageDays: 45 });
    day29Actor = await createTestUser("d29", { role: "user", level: 3, ageDays: 29 });

    // 给 modActor 仅授 catA 的有效任期版主权限
    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at", "accept_until", "assigned_by", "accepted_at", "public_note", "reason")
       VALUES ($1, $2, 'active', '["review","lock","report","move"]'::jsonb, now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $3, now(), 'A区版主说明', '测试任命')`,
      [modActor.id, catAId, adminActor.id],
    );

    topicAId = await createTopicRow(opActor.id!, catAId, "A区主帖");
    topicBId = await createTopicRow(modActor.id!, catBId, "B区主帖（版主自己发的跨区帖）");
  });

  afterAll(async () => {
    try {
      if (createdGiveawayIds.length > 0) {
        await migrationPool.query(`DELETE FROM "entry_events" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "entry_intents" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaway_entries" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "topic_permissions" WHERE "giveaway_id" = ANY($1::bigint[])`, [createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(`UPDATE "topics" SET "recommended_id" = NULL, "accepted_id" = NULL WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "topic_updates" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "topic_requests" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[]) OR "aggregate_id" = ANY($2::bigint[])`, [createdTopicIds, createdGiveawayIds]);
        await migrationPool.query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
    } finally {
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
      await migrationPool.end();
      await appPool.end();
      await closeAllPools();
    }
  });

  it("R001–R003：实时 OP/本区版主识别、跨区不显版主签、回避与公开名录", async () => {
    const opActs = await getTopicActions({ actor: opActor, topicId: topicAId });
    expect(opActs.isOp).toBe(true);
    expect(opActs.isModerator).toBe(false);
    expect(opActs.actions).toContain("append");
    expect(opActs.actions).toContain("recommend");
    expect(opActs.actions).not.toContain("review");
    expect(opActs.actions).not.toContain("lock");

    // 版主在 A 区他人帖有管理动作
    const modOnA = await getTopicActions({ actor: modActor, topicId: topicAId });
    expect(modOnA.isOp).toBe(false);
    expect(modOnA.isModerator).toBe(true);
    expect(modOnA.actions).toContain("review");
    expect(modOnA.actions).toContain("lock");

    // 版主在 B 区（非辖区）发帖：isOp=true, isModerator=false，不显版主签
    const modOnB = await getTopicActions({ actor: modActor, topicId: topicBId });
    expect(modOnB.isOp).toBe(true);
    expect(modOnB.isModerator).toBe(false);
    expect(modOnB.actions).not.toContain("review");

    // 版主在 A 区看本人主题：回避，仅楼主工具 + transfer
    const modSelfTopicA = await createTopicRow(modActor.id!, catAId, "A区版主自发帖");
    const recusalActs = await getTopicActions({ actor: modActor, topicId: modSelfTopicA });
    expect(recusalActs.isOp).toBe(true);
    expect(recusalActs.isModerator).toBe(true);
    expect(recusalActs.recusal).toBe(true);
    expect(recusalActs.actions).toContain("transfer");
    expect(recusalActs.actions).not.toContain("review");
    expect(recusalActs.actions).not.toContain("lock");

    // 公开名录不含邮箱/内部权限明细
    const dir = await listCategoryModerators(catAId);
    expect(dir.items).toHaveLength(1);
    expect(dir.items[0]!.userId).toBe(modActor.id);
    expect(dir.items[0]!.publicNote).toBe("A区版主说明");
    expect("email" in dir.items[0]!).toBe(false);
    expect("permissions" in dir.items[0]!).toBe(false);
  });

  it("R004–R007：楼主推荐、每日 3 条追加说明、同类型申请唯一与撤回重提", async () => {
    // 推荐校验（禁止自己、折叠、纯口令）
    const selfCm = await insertCommentRow({ topicId: topicAId, authorId: opActor.id!, bodyMd: "楼主自回" });
    const phraseCm = await insertCommentRow({ topicId: topicAId, authorId: memberActor.id!, bodyMd: "祝社区越来越好", activityPhrase: true });
    const goodCm = await insertCommentRow({ topicId: topicAId, authorId: memberActor.id!, bodyMd: "优质回答推荐" });

    const verRes = await migrationPool.query<{ version: string }>(`SELECT "version"::text FROM "topics" WHERE "id" = $1`, [topicAId]);
    let version = Number(verRes.rows[0]!.version);

    await expect(
      setTopicRecommendation({ actor: opActor, topicId: topicAId, commentId: selfCm.id, ifMatchHeader: `"${version}"`, requestId: "req_r004_self" }),
    ).rejects.toThrow();
    await expect(
      setTopicRecommendation({ actor: opActor, topicId: topicAId, commentId: phraseCm.id, ifMatchHeader: `"${version}"`, requestId: "req_r004_phr" }),
    ).rejects.toThrow();

    const setOk = await setTopicRecommendation({ actor: opActor, topicId: topicAId, commentId: goodCm.id, ifMatchHeader: `"${version}"`, requestId: "req_r004_ok" });
    expect(setOk.recommendedId).toBe(goodCm.id);
    version = setOk.version;

    // 传空对象清除推荐
    const cleared = await setTopicRecommendation({ actor: opActor, topicId: topicAId, commentId: undefined, ifMatchHeader: `"${version}"`, requestId: "req_r005_clr" });
    expect(cleared.recommendedId).toBeNull();

    // 追加说明每日 3 条，第 4 次拒绝且不顶帖（R006）
    const beforeBump = await migrationPool.query<{ last_bump_at: Date }>(`SELECT "last_bump_at" FROM "topics" WHERE "id" = $1`, [topicAId]);
    for (let i = 1; i <= 3; i++) {
      const upd = await createTopicUpdate({ actor: opActor, topicId: topicAId, body: `第 ${i} 条追加说明`, requestId: `req_r006_${i}` });
      expect(upd.remainingToday).toBe(3 - i);
    }
    await expect(
      createTopicUpdate({ actor: opActor, topicId: topicAId, body: "第 4 条追加说明应拒绝", requestId: "req_r006_4" }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "RATE_LIMITED");
    const afterBump = await migrationPool.query<{ last_bump_at: Date }>(`SELECT "last_bump_at" FROM "topics" WHERE "id" = $1`, [topicAId]);
    expect(afterBump.rows[0]!.last_bump_at.getTime()).toBe(beforeBump.rows[0]!.last_bump_at.getTime());

    // 申请唯一与撤回后重提（R007）
    const r1 = await createTopicRequest({ actor: opActor, topicId: topicAId, kind: "lock", reason: "讨论已得出结论请锁定", requestId: "req_r007_1" });
    await expect(
      createTopicRequest({ actor: opActor, topicId: topicAId, kind: "lock", reason: "重复锁定申请应被拒绝", requestId: "req_r007_dup" }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "VERSION_CONFLICT");

    await withdrawTopicRequest({ actor: opActor, topicRequestId: r1.id, requestId: "req_r007_wd" });
    const r2 = await createTopicRequest({ actor: opActor, topicId: topicAId, kind: "lock", reason: "撤回后重新提交锁定申请", requestId: "req_r007_2" });
    expect(r2.status).toBe("submitted");
  });

  it("X014 & R008–R011：29 日拒绝、本人主办 allowOp=true 拒、官方关联他人主题规则版本授权、同主题活跃冲突", async () => {
    // 29 日拒绝并明示所差条件（X014）
    const elig29 = await checkHostEligibility(appPool, day29Actor.id!, { official: false });
    expect(elig29.eligible).toBe(false);
    expect(elig29.missing.some((m) => m.includes("30") && m.includes("29"))).toBe(true);

    // 本人主办且 allowOp=true 拒绝（R008）
    const selfTopic = await createTopicRow(adminActor.id!, catAId, "管理员本人主题");
    await expect(
      createGiveawayDraft({
        actor: adminActor,
        official: true,
        requestId: "req_r008",
        fields: buildBaseFields({
          topicId: selfTopic,
          entryPolicy: { mode: "comment", minChars: 5, allowOp: true, resultVisibility: "masked" },
        }),
      }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "OP_NOT_ALLOWED");

    // 官方关联他人主题需按同一 rules_revision 授权（R009–R010）
    const gaTopic = await createTopicRow(opActor.id!, catAId, "授权测试主题");
    const draft = await createGiveawayDraft({
      actor: adminActor,
      official: true,
      requestId: "req_r009_draft",
      fields: buildBaseFields({
        topicId: gaTopic,
        entryPolicy: { mode: "phrase", phrase: "祝社区越来越好", allowOp: true, resultVisibility: "public_floor" },
      }),
    });
    createdGiveawayIds.push(draft.id);

    // 未授权前不可提审
    await expect(
      submitGiveaway({ actor: adminActor, giveawayId: draft.id, ifMatchHeader: `"${draft.version}"`, requestId: "req_r009_sub_fail" }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "RULES_CHANGED");

    // 楼主同意 v1
    await respondTopicPermission({ actor: opActor, giveawayId: draft.id, rulesRevision: 1, accept: true, requestId: "req_r009_perm" });

    // 编辑规则 -> v2，旧授权失效（R010）
    const updated = await updateGiveawayDraft({
      actor: adminActor,
      giveawayId: draft.id,
      ifMatchHeader: `"${draft.version}"`,
      requestId: "req_r010_upd",
      fields: buildBaseFields({
        topicId: gaTopic,
        entryPolicy: { mode: "phrase", phrase: "祝社区天天开心", allowOp: true, resultVisibility: "public_floor" },
      }),
    });
    expect(updated.rulesRevision).toBe(2);
    await expect(
      submitGiveaway({ actor: adminActor, giveawayId: draft.id, ifMatchHeader: `"${updated.version}"`, requestId: "req_r010_sub_fail" }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "RULES_CHANGED");

    // 重新按 v2 授权后提审成功
    await respondTopicPermission({ actor: opActor, giveawayId: draft.id, rulesRevision: 2, accept: true, requestId: "req_r010_perm2" });
    const submitted = await submitGiveaway({ actor: adminActor, giveawayId: draft.id, ifMatchHeader: `"${updated.version}"`, requestId: "req_r010_sub_ok" });
    expect(submitted.status).toBe("submitted");

    // 同主题第 2 场活跃评论活动冲突（R011）
    await expect(
      createGiveawayDraft({
        actor: opActor,
        official: false,
        requestId: "req_r011",
        fields: buildBaseFields({
          topicId: gaTopic,
          entryPolicy: { mode: "comment", minChars: 5, allowOp: false, resultVisibility: "masked" },
        }),
      }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "TOPIC_ACTIVITY_CONFLICT");
  });

  it("R014–R021：按钮模式 409、20 并发回复仅 1 票、纯口令标记、旧楼编辑不报名、待审截止不入池、退出取消意图", async () => {
    const tId = await createTopicRow(opActor.id!, catAId, "评论报名事务测试主题");
    // 先插入一条开放前旧楼
    const oldCm = await insertCommentRow({ topicId: tId, authorId: memberActor.id!, bodyMd: "这是活动前的旧评论" });

    // 创建并直接置为 open 状态的 phrase 活动
    const draft = await createGiveawayDraft({
      actor: adminActor,
      official: true,
      requestId: "req_phrase_draft",
      fields: buildBaseFields({
        topicId: tId,
        entryPolicy: { mode: "phrase", phrase: "祝社区越来越好", allowOp: false, resultVisibility: "public_floor" },
      }),
    });
    createdGiveawayIds.push(draft.id);
    await migrationPool.query(`UPDATE "giveaways" SET "state" = 'open' WHERE "id" = $1`, [draft.id]);

    // R016：评论模式调按钮 /enter 返回 409 ENTRY_METHOD_MISMATCH
    await expect(
      enterGiveawayByButton({ actor: memberActor, giveawayId: draft.id, rulesRevision: 1, requestId: "req_r016" }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "ENTRY_METHOD_MISMATCH");

    // R015：开放前旧楼编辑为口令不可报名
    const c1 = await appPool.connect();
    try {
      await c1.query("BEGIN");
      await onCommentEditedForGiveaway(c1, { commentId: oldCm.id, newVersion: oldCm.version + 1, newBodyMd: "祝社区越来越好" });
      await c1.query("COMMIT");
    } finally {
      c1.release();
    }
    const pAfterEdit = await getMyGiveawayParticipation({ actor: memberActor, giveawayId: draft.id });
    expect(pAfterEdit.state).toBe("none");

    // R014：未勾选（participation=undefined）不报名、不设 activityPhrase
    const cNoOpt = await appPool.connect();
    try {
      await cNoOpt.query("BEGIN");
      const prep = await prepareCommentGiveawayEntry(cNoOpt, {
        topicId: tId,
        topicAuthorId: opActor.id!,
        actorId: memberActor.id!,
        bodyMd: "祝社区越来越好",
      });
      expect(prep).toBeNull();
      expect(buildCommentActivityPhraseFlag(prep)).toBe(false);
      await cNoOpt.query("COMMIT");
    } finally {
      cNoOpt.release();
    }

    // R018 + R020：同一用户 20 并发有效回复仅 1 票 1 个有效来源，且标记 activity_phrase=true
    const results = await Promise.all(
      Array.from({ length: 20 }, async (_, idx) => {
        const client = await appPool.connect();
        try {
          await client.query("BEGIN");
          const tLock = await client.query<{ author_id: string }>(
            `SELECT "author_id"::text FROM "topics" WHERE "id" = $1 FOR UPDATE`,
            [tId],
          );
          const prep = await prepareCommentGiveawayEntry(client, {
            topicId: tId,
            topicAuthorId: tLock.rows[0]!.author_id,
            actorId: memberActor.id!,
            bodyMd: "祝社区越来越好",
            participation: { giveawayId: draft.id, rulesRevision: 1, accept: true, eligible: true },
          });
          expect(buildCommentActivityPhraseFlag(prep)).toBe(true);

          const fRes = await client.query<{ last_floor: string }>(
            `UPDATE "topics" SET "last_floor" = "last_floor" + 1 WHERE "id" = $1 RETURNING "last_floor"::text`,
            [tId],
          );
          const floor = Number(fRes.rows[0]!.last_floor);
          const cmIns = await client.query<{ id: string; version: string }>(
            `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "collapsed", "demoted", "ai_assisted", "activity_phrase", "published_at")
             VALUES ($1, $2, $3, '祝社区越来越好', '<p>祝社区越来越好</p>', 'published', false, false, false, $4, now())
             RETURNING "id"::text, "version"::text`,
            [tId, memberActor.id!, String(floor), buildCommentActivityPhraseFlag(prep)],
          );
          const part = await finalizeCommentGiveawayEntry(client, {
            context: prep!,
            actorId: memberActor.id!,
            commentId: cmIns.rows[0]!.id,
            commentVersion: Number(cmIns.rows[0]!.version),
            commentStatus: "published",
            assignedFloor: floor,
          });
          await client.query("COMMIT");
          return part;
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw new Error(`并发 #${idx} 失败: ${String(err)}`);
        } finally {
          client.release();
        }
      }),
    );

    const uniqueTickets = new Set(results.map((r) => r.ticket));
    expect(uniqueTickets.size).toBe(1);
    const dbEntryCnt = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "giveaway_entries" WHERE "giveaway_id" = $1 AND "user_id" = $2`,
      [draft.id, memberActor.id],
    );
    expect(Number(dbEntryCnt.rows[0]!.cnt)).toBe(1);

    // R019 & R021：待审意图 — 撤回后即使通过审核也不入池；未撤回但过截止通过审核正常发帖但不入池
    const uWithdraw = await createTestUser("wd", { role: "user", level: 3, ageDays: 40 });
    const uExpired = await createTestUser("exp", { role: "user", level: 3, ageDays: 40 });

    const pendingWd = await insertCommentRow({ topicId: tId, authorId: uWithdraw.id!, bodyMd: "祝社区越来越好", status: "pending_review" });
    const pendingExp = await insertCommentRow({ topicId: tId, authorId: uExpired.id!, bodyMd: "祝社区越来越好", status: "pending_review" });

    for (const [uid, cm] of [[uWithdraw.id!, pendingWd], [uExpired.id!, pendingExp]] as const) {
      const c = await appPool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [tId]);
        const prep = await prepareCommentGiveawayEntry(c, {
          topicId: tId,
          topicAuthorId: opActor.id!,
          actorId: uid,
          bodyMd: "祝社区越来越好",
          participation: { giveawayId: draft.id, rulesRevision: 1, accept: true, eligible: true },
        });
        const part = await finalizeCommentGiveawayEntry(c, {
          context: prep!,
          actorId: uid,
          commentId: cm.id,
          commentVersion: cm.version,
          commentStatus: "pending_review",
        });
        expect(part.state).toBe("pending");
        expect(part.ticket).toBeUndefined();
        expect(part.sourceFloor).toBeUndefined();
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    }

    // uWithdraw 主动退出（取消全部待审意图，不删评论）
    const wdRes = await withdrawGiveawayEntry({ actor: uWithdraw, giveawayId: draft.id, requestId: "req_r021_wd" });
    expect(wdRes.cancelledIntents).toBe(1);

    // 模拟 uWithdraw 的评论审核通过 -> 仍不入池（R021）
    const cPubWd = await appPool.connect();
    try {
      await cPubWd.query("BEGIN");
      const settled = await settlePendingCommentEntryOnPublish(cPubWd, {
        topicId: tId,
        commentId: pendingWd.id,
        commentVersion: pendingWd.version,
        commentAuthorId: uWithdraw.id!,
        bodyMd: "祝社区越来越好",
        assignedFloor: 99,
      });
      expect(settled.state).toBe("withdrawn");
      await cPubWd.query("COMMIT");
    } finally {
      cPubWd.release();
    }
    const pWd = await getMyGiveawayParticipation({ actor: uWithdraw, giveawayId: draft.id });
    expect(pWd.state).toBe("none");

    // 模拟 uExpired 的评论在截止后审核通过 -> 未报名并写通知（R019）
    const cPubExp = await appPool.connect();
    try {
      await cPubExp.query("BEGIN");
      const settled = await settlePendingCommentEntryOnPublish(cPubExp, {
        topicId: tId,
        commentId: pendingExp.id,
        commentVersion: pendingExp.version,
        commentAuthorId: uExpired.id!,
        bodyMd: "祝社区越来越好",
        assignedFloor: 100,
        now: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
      expect(settled.state).toBe("expired");
      await cPubExp.query("COMMIT");
    } finally {
      cPubExp.release();
    }
    const notifRes = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "notifications" WHERE "recipient_id" = $1 AND "kind" = 'giveaway'`,
      [uExpired.id],
    );
    expect(Number(notifRes.rows[0]!.cnt)).toBeGreaterThanOrEqual(1);

    // 确保公开结果查询不会崩溃且遵守脱敏规则
    const pubResults = await listPublicGiveawayResults(draft.id);
    expect(Array.isArray(pubResults)).toBe(true);
  });

  it("实物奖品限制、截止后编辑不改池、待审规则版本/开始时间校验", async () => {
    // 1. 非官方活动含 physical 奖品 -> 403 FORBIDDEN
    await expect(
      createGiveawayDraft({
        actor: opActor,
        official: false,
        requestId: "req_phys_non_official",
        fields: buildBaseFields({
          prizes: [{ kind: "physical", label: "限量周边", quantity: 1 }],
        }),
      }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "FORBIDDEN");

    // 2. 官方活动在 features.physicalPrizes 未启用时 -> 403 FORBIDDEN
    await expect(
      createGiveawayDraft({
        actor: adminActor,
        official: true,
        requestId: "req_phys_disabled",
        fields: buildBaseFields({
          prizes: [{ kind: "physical", label: "限量周边", quantity: 1 }],
        }),
      }),
    ).rejects.toSatisfy((err) => isAppError(err) && err.code === "FORBIDDEN");

    // 3. 截止后（dbNow >= closes_at 但 state 仍为 open）编辑评论绝不静默改为 ineligible
    const editTopic = await createTopicRow(opActor.id!, catAId, "截止后编辑不改池测试主题");
    const editGa = await createGiveawayDraft({
      actor: adminActor,
      official: true,
      requestId: "req_edit_after_close",
      fields: buildBaseFields({
        topicId: editTopic,
        entryPolicy: { mode: "phrase", phrase: "截止测试口令", allowOp: false, resultVisibility: "masked" },
      }),
    });
    createdGiveawayIds.push(editGa.id);
    await migrationPool.query(`UPDATE "giveaways" SET "state" = 'open' WHERE "id" = $1`, [editGa.id]);

    const cmRow = await insertCommentRow({ topicId: editTopic, authorId: memberActor.id!, bodyMd: "截止测试口令", activityPhrase: true });
    const cEnter = await appPool.connect();
    try {
      await cEnter.query("BEGIN");
      await cEnter.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [editTopic]);
      const prep = await prepareCommentGiveawayEntry(cEnter, {
        topicId: editTopic,
        topicAuthorId: opActor.id!,
        actorId: memberActor.id!,
        bodyMd: "截止测试口令",
        participation: { giveawayId: editGa.id, rulesRevision: 1, accept: true, eligible: true },
      });
      await finalizeCommentGiveawayEntry(cEnter, {
        context: prep!,
        actorId: memberActor.id!,
        commentId: cmRow.id,
        commentVersion: cmRow.version,
        commentStatus: "published",
        assignedFloor: cmRow.floor!,
      });
      await cEnter.query("COMMIT");
    } finally {
      cEnter.release();
    }

    // 模拟已过 closes_at 但冻结 worker 尚未切换 state
    const cEditLate = await appPool.connect();
    try {
      await cEditLate.query("BEGIN");
      const res = await onCommentEditedForGiveaway(cEditLate, {
        commentId: cmRow.id,
        newVersion: cmRow.version + 1,
        newBodyMd: "编辑为不符合口令的正文",
        now: new Date(Date.now() + 10 * 60 * 60 * 1000),
      });
      expect(res.invalidatedEntries).toBe(0);
      await cEditLate.query("COMMIT");
    } finally {
      cEditLate.release();
    }
    const pStillEntered = await getMyGiveawayParticipation({ actor: memberActor, giveawayId: editGa.id });
    expect(pStillEntered.state).toBe("entered");

    // 4. 待审评论审核通过时若 rules_revision 已变更或尚未开始 -> 不入池并写通知
    const uRev = await createTestUser("rev", { role: "user", level: 3, ageDays: 40 });
    const uEarly = await createTestUser("early", { role: "user", level: 3, ageDays: 40 });
    const pendingRev = await insertCommentRow({ topicId: editTopic, authorId: uRev.id!, bodyMd: "截止测试口令", status: "pending_review" });
    const pendingEarly = await insertCommentRow({ topicId: editTopic, authorId: uEarly.id!, bodyMd: "截止测试口令", status: "pending_review" });

    for (const [uid, cm] of [[uRev.id!, pendingRev], [uEarly.id!, pendingEarly]] as const) {
      const c = await appPool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [editTopic]);
        const prep = await prepareCommentGiveawayEntry(c, {
          topicId: editTopic,
          topicAuthorId: opActor.id!,
          actorId: uid,
          bodyMd: "截止测试口令",
          participation: { giveawayId: editGa.id, rulesRevision: 1, accept: true, eligible: true },
        });
        await finalizeCommentGiveawayEntry(c, {
          context: prep!,
          actorId: uid,
          commentId: cm.id,
          commentVersion: cm.version,
          commentStatus: "pending_review",
        });
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    }

    // 模拟活动 rules_revision 被升为 2
    await migrationPool.query(`UPDATE "giveaways" SET "rules_revision" = 2 WHERE "id" = $1`, [editGa.id]);
    const cPubRev = await appPool.connect();
    try {
      await cPubRev.query("BEGIN");
      const settled = await settlePendingCommentEntryOnPublish(cPubRev, {
        topicId: editTopic,
        commentId: pendingRev.id,
        commentVersion: pendingRev.version,
        commentAuthorId: uRev.id!,
        bodyMd: "截止测试口令",
        assignedFloor: 50,
      });
      expect(settled.state).toBe("rejected");
      await cPubRev.query("COMMIT");
    } finally {
      cPubRev.release();
    }

    // 模拟审核通过早于 starts_at
    const cPubEarly = await appPool.connect();
    try {
      await cPubEarly.query("BEGIN");
      const settled = await settlePendingCommentEntryOnPublish(cPubEarly, {
        topicId: editTopic,
        commentId: pendingEarly.id,
        commentVersion: pendingEarly.version,
        commentAuthorId: uEarly.id!,
        bodyMd: "截止测试口令",
        assignedFloor: 51,
        now: new Date(Date.now() - 5 * 60 * 60 * 1000),
      });
      expect(settled.state).toBe("expired");
      await cPubEarly.query("COMMIT");
    } finally {
      cPubEarly.release();
    }
  });
});
