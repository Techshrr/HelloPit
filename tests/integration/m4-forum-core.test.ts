import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { decryptEnvelope } from "@/lib/crypto";
import { isAppError } from "@/lib/http/errors";
import {
  acceptTopicAnswer,
  createComment,
  createTopic,
  deleteDraft,
  getTopicDetail,
  listActiveCategories,
  listTopicCommentsWithSummary,
  moderateCommentVisibility,
  proposeTag,
  publishPendingComment,
  saveDraft,
  suggestTags,
  updateTopic,
  withdrawComment,
  withdrawTopic,
} from "@/modules/community";
import {
  LocalStorageAdapter,
  authorizeAndReadAsset,
  cleanupOrphanAssets,
  uploadImageAsset,
} from "@/modules/media";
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

describe("M4 forum-core PostgreSQL 集成测试 (Q024–Q028)", () => {
  const tag = `m4fc_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;
  let tmpUploadDir: string;
  let storage: LocalStorageAdapter;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTagIds: string[] = [];
  const createdAliasIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdAssetIds: string[] = [];
  const createdGiveawayIds: string[] = [];

  let generalCategoryId = "";
  let qaCategoryId = "";
  let authorUser!: AuthActor;
  let otherUser!: AuthActor;
  let modUser!: AuthActor;
  let samplePngBuffer!: Buffer;

  async function createTestUser(suffix: string, role: "user" | "moderator" = "user"): Promise<AuthActor> {
    const uname = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch",
          "sandbox_until", "reputation", "received_likes", "created_at")
       VALUES ($1, $2, $2, $3, $4, 'active', 0, now() - interval '10 days', 80, 3, now() - interval '10 days')
       RETURNING "id"::text`,
      [uname, email, `测试用户_${suffix}`, role],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    if (role === "moderator") {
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
      mfaEnabled: role === "moderator",
    };
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    if (!process.env.DATABASE_URL || !process.env.MIGRATION_DATABASE_URL) {
      throw new Error("缺少 DATABASE_URL / MIGRATION_DATABASE_URL，无法运行集成测试");
    }
    tmpUploadDir = await fsp.mkdtemp(path.join(os.tmpdir(), "of-m4-uploads-"));
    process.env.UPLOAD_DIR = tmpUploadDir;
    storage = new LocalStorageAdapter(tmpUploadDir);

    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    appPool = getAppPool();

    samplePngBuffer = await sharp({
      create: { width: 320, height: 240, channels: 3, background: { r: 60, g: 130, b: 200 } },
    })
      .png()
      .toBuffer();

    const cats = await listActiveCategories(appPool);
    generalCategoryId = cats.items.find((c) => !c.isQa)?.id ?? "";
    qaCategoryId = cats.items.find((c) => c.isQa)?.id ?? "";
    if (!generalCategoryId || !qaCategoryId) {
      throw new Error("种子分类缺失，请先执行 db:seed");
    }

    authorUser = await createTestUser("author");
    otherUser = await createTestUser("other");
    modUser = await createTestUser("mod", "moderator");

    await migrationPool.query(
      `INSERT INTO "moderator_scopes"
         ("user_id", "category_id", "state", "permissions", "starts_at", "ends_at", "accept_until", "assigned_by", "accepted_at", "reason")
       VALUES ($1, $2, 'active', '["review","lock","report","resolve"]'::jsonb,
               now() - interval '1 day', now() + interval '30 days', now() + interval '7 days', $1, now(), 'test scope')`,
      [modUser.id, qaCategoryId],
    );
  });

  afterAll(async () => {
    try {
      if (createdGiveawayIds.length > 0) {
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "id" = ANY($1::bigint[])`, [createdGiveawayIds]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "risk_signals"
           WHERE ("kind" = 'topic' AND "resource_id" = ANY($1::bigint[]))
              OR ("kind" = 'comment' AND "resource_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[])))`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "cases"
           WHERE ("kind" LIKE '%topic%' AND "resource_id" = ANY($1::bigint[]))
              OR ("kind" LIKE '%comment%' AND "resource_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[])))`,
          [createdTopicIds],
        );
        await migrationPool.query(`DELETE FROM "giveaways" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(
          `DELETE FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = ANY($1::bigint[])`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "outbound_links" WHERE "source_type" = 'comment' AND "source_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[]) OR "comment_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "asset_links" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "asset_links" WHERE "kind" = 'comment' AND "resource_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[]))`,
          [createdTopicIds],
        );
        await migrationPool.query(
          `DELETE FROM "outbox" WHERE ("kind" LIKE 'topic.%' AND "aggregate_id" = ANY($1::bigint[]))
             OR ("kind" LIKE 'comment.%' AND "aggregate_id" IN (SELECT "id" FROM "comments" WHERE "topic_id" = ANY($1::bigint[])))`,
          [createdTopicIds],
        );
        await migrationPool.query(`DELETE FROM "topic_tags" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "progress_events"
           WHERE "instance_id" IN (SELECT "id" FROM "task_instances" WHERE "user_id" = ANY($1::bigint[]))`,
          [createdUserIds],
        );
        await migrationPool.query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "reputation_events" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "drafts" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "tag_suggestions" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "moderator_scopes" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds]);
      }
      if (createdAssetIds.length > 0) {
        await migrationPool.query(`DELETE FROM "asset_links" WHERE "asset_id" = ANY($1::bigint[])`, [createdAssetIds]);
        await migrationPool.query(`DELETE FROM "assets" WHERE "id" = ANY($1::bigint[])`, [createdAssetIds]);
      }
      if (createdAliasIds.length > 0) {
        await migrationPool.query(`DELETE FROM "aliases" WHERE "id" = ANY($1::bigint[])`, [createdAliasIds]);
      }
      if (createdTagIds.length > 0) {
        await migrationPool.query(`DELETE FROM "tags" WHERE "id" = ANY($1::bigint[])`, [createdTagIds]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
      }
    } finally {
      await migrationPool.end().catch(() => {});
      await closeAllPools();
      if (tmpUploadDir) {
        await fsp.rm(tmpUploadDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  it("M4-03 图片生命周期：草稿图隔离 404、绑定变 ready、移最后引用拒读、孤儿清理保护有引用/草稿资产", async () => {
    // 1. 上传图片初始为 quarantined
    const asset1 = await uploadImageAsset({
      ownerId: authorUser.id!,
      purpose: "topic",
      alt: "测试图片",
      rawBuffer: samplePngBuffer,
      storage,
    });
    createdAssetIds.push(asset1.id);

    // 本人可读，他人与匿名 404
    const ownerRead = await authorizeAndReadAsset({ assetId: asset1.id, viewer: authorUser, storage });
    expect(ownerRead.mime).toBe("image/webp");
    await expect(
      authorizeAndReadAsset({ assetId: asset1.id, viewer: otherUser, storage }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      authorizeAndReadAsset({ assetId: asset1.id, viewer: { id: null, role: "guest" }, storage }),
    ).rejects.toMatchObject({ status: 404 });

    // 2. 绑定至公开主题 -> 变为 ready -> 访客可读
    const topic = await createTopic({
      actor: authorUser,
      input: {
        title: `含图主题 ${tag}`,
        body: `这是包含上传图片与外链 [示例站点](https://example.org/doc) 的正文。`,
        categoryId: generalCategoryId,
        tagIds: [],
        assetIds: [asset1.id],
        aiAssisted: false,
      },
    });
    createdTopicIds.push(topic.id);

    const guestRead = await authorizeAndReadAsset({
      assetId: asset1.id,
      viewer: { id: null, role: "guest" },
      storage,
    });
    expect(guestRead.buffer.byteLength).toBeGreaterThan(0);

    // 验证外链已写入 outbound_links 且密文可解密
    const linkRes = await migrationPool.query<{ ref: string; sealed_url: string; host_ascii: string }>(
      `SELECT "ref", "sealed_url", "host_ascii" FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = $1`,
      [topic.id],
    );
    expect(linkRes.rows.length).toBe(1);
    const ref = linkRes.rows[0]!.ref;
    expect(Buffer.from(ref, "base64url").byteLength).toBeGreaterThanOrEqual(16);
    expect(decryptEnvelope(linkRes.rows[0]!.sealed_url, `outbound_link:${ref}`)).toBe("https://example.org/doc");
    const detail = await getTopicDetail({ topicId: topic.id, viewer: { id: null, role: "guest" } });
    expect(detail.bodyHtml).toContain(`/jump/${ref}`);

    // 3. 移除最后一条引用（仍为 ready） -> 访客与本人均拒绝读取 404
    await migrationPool.query(`DELETE FROM "asset_links" WHERE "asset_id" = $1`, [asset1.id]);
    await expect(
      authorizeAndReadAsset({ assetId: asset1.id, viewer: { id: null, role: "guest" }, storage }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      authorizeAndReadAsset({ assetId: asset1.id, viewer: authorUser, storage }),
    ).rejects.toMatchObject({ status: 404 });

    // 重新绑定以便测试孤儿清理保护
    await migrationPool.query(
      `INSERT INTO "asset_links" ("asset_id", "kind", "resource_id", "slot") VALUES ($1, 'topic', $2, 'body')`,
      [asset1.id, topic.id],
    );

    // 4. 孤儿清理：>24h 有引用不删、>24h 被草稿保护不删、>24h 无引用无草稿被删除
    const draftProtected = await uploadImageAsset({
      ownerId: authorUser.id!,
      purpose: "topic",
      rawBuffer: samplePngBuffer,
      storage,
    });
    const trueOrphan = await uploadImageAsset({
      ownerId: authorUser.id!,
      purpose: "topic",
      rawBuffer: samplePngBuffer,
      storage,
    });
    createdAssetIds.push(draftProtected.id, trueOrphan.id);

    // 全部回拨到 26 小时前
    await migrationPool.query(
      `UPDATE "assets" SET "created_at" = now() - interval '26 hours' WHERE "id" = ANY($1::bigint[])`,
      [[asset1.id, draftProtected.id, trueOrphan.id]],
    );
    await saveDraft({
      userId: authorUser.id!,
      context: `orphan_guard_${tag}`,
      content: { body: "draft protecting asset", assetIds: [draftProtected.id], baseVersion: 0 },
    });

    const cleanup = await cleanupOrphanAssets({ storage });
    expect(cleanup.deletedIds).toContain(trueOrphan.id);
    expect(cleanup.deletedIds).not.toContain(asset1.id);
    expect(cleanup.deletedIds).not.toContain(draftProtected.id);
    expect(cleanup.skippedProtectedIds).toContain(draftProtected.id);

    await deleteDraft({ userId: authorUser.id!, context: `orphan_guard_${tag}` });
  });

  it("M4-04 分类/标签别名归一去重、3 vs 4 标签、草稿版本冲突与精确删除", async () => {
    // 模拟真实发帖冷却间隔已过（normalTopicCooldownSeconds=60s）
    if (createdTopicIds.length > 0) {
      await migrationPool.query(
        `UPDATE "topics" SET "created_at" = now() - interval '2 minutes' WHERE "id" = ANY($1::bigint[])`,
        [createdTopicIds],
      );
    }
    const t1 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status") VALUES ($1, $2, 5, 'active') RETURNING "id"::text`,
      [`${tag}-ts`, `TS_${tag}`],
    );
    const t2 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status") VALUES ($1, $2, 3, 'active') RETURNING "id"::text`,
      [`${tag}-pg`, `PG_${tag}`],
    );
    const t3 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status") VALUES ($1, $2, 2, 'active') RETURNING "id"::text`,
      [`${tag}-rs`, `RS_${tag}`],
    );
    const t4 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status") VALUES ($1, $2, 1, 'active') RETURNING "id"::text`,
      [`${tag}-go`, `GO_${tag}`],
    );
    createdTagIds.push(t1.rows[0]!.id, t2.rows[0]!.id, t3.rows[0]!.id, t4.rows[0]!.id);

    const aliasRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "aliases" ("kind", "slug", "canonical_slug") VALUES ('tag', $1, $2) RETURNING "id"::text`,
      [`${tag}-alias-ts`, `${tag}-ts`],
    );
    createdAliasIds.push(aliasRes.rows[0]!.id);

    const suggested = await suggestTags(`  ${tag.toUpperCase()}-ALIAS-TS  `);
    expect(suggested.items.some((x) => x.id === t1.rows[0]!.id)).toBe(true);

    const proposed = await proposeTag({ userId: authorUser.id!, label: `  新标签_${tag}  ` });
    expect(proposed.ok).toBe(true);

    // 4 标签拒绝
    await expect(
      createTopic({
        actor: authorUser,
        input: {
          title: `四标签越界测试 ${tag}`,
          body: "测试四个标签必须被拒绝并提示。",
          categoryId: generalCategoryId,
          tagIds: [t1.rows[0]!.id, t2.rows[0]!.id, t3.rows[0]!.id, t4.rows[0]!.id],
          aiAssisted: false,
        },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    // 双标签编辑草稿冲突 409
    const ctxKey = `new_topic_${tag}`;
    const d1 = await saveDraft({
      userId: authorUser.id!,
      context: ctxKey,
      content: { title: "第一版草稿", body: "这是第一版内容", baseVersion: 0 },
    });
    expect(d1.version).toBe(1);

    const d2 = await saveDraft({
      userId: authorUser.id!,
      context: ctxKey,
      content: { title: "第二版草稿", body: "这是第二版内容", baseVersion: 1 },
    });
    expect(d2.version).toBe(2);

    try {
      await saveDraft({
        userId: authorUser.id!,
        context: ctxKey,
        content: { title: "过期标签页覆盖", body: "试图覆盖v2", baseVersion: 1 },
      });
      throw new Error("应当抛出 VERSION_CONFLICT");
    } catch (err) {
      expect(isAppError(err)).toBe(true);
      if (isAppError(err)) {
        expect(err.code).toBe("VERSION_CONFLICT");
        expect(err.details?.currentVersion).toBe(2);
        expect(err.details?.expectedVersion).toBe(1);
      }
    }

    // 3 标签发布成功，且传入旧草稿版本 1 不会误删已更新的草稿版本 2
    const created = await createTopic({
      actor: authorUser,
      input: {
        title: `三标签正常发帖 ${tag}`,
        body: "测试三个标签正常发布并且不误删新版草稿。",
        categoryId: generalCategoryId,
        tagIds: [t1.rows[0]!.id, t2.rows[0]!.id, t3.rows[0]!.id],
        aiAssisted: false,
        draftId: d1.id,
        draftVersion: 1,
      },
    });
    createdTopicIds.push(created.id);

    const draftCheck = await migrationPool.query<{ version: string }>(
      `SELECT "version"::text FROM "drafts" WHERE "id" = $1`,
      [d1.id],
    );
    expect(draftCheck.rows[0]?.version).toBe("2");

    const outboxCheck = await migrationPool.query<{ kind: string }>(
      `SELECT "kind" FROM "outbox" WHERE "aggregate_id" = $1 AND "kind" = 'topic.published'`,
      [created.id],
    );
    expect(outboxCheck.rows.length).toBe(1);
  });

  it("M4-05 编辑 30 分钟进复审仍显旧版、编辑不顶帖、锁帖拒回复、有回复禁撤回、采纳隐藏自动清空", async () => {
    // 模拟真实发帖冷却间隔已过（normalTopicCooldownSeconds=60s）
    if (createdTopicIds.length > 0) {
      await migrationPool.query(
        `UPDATE "topics" SET "created_at" = now() - interval '2 minutes' WHERE "id" = ANY($1::bigint[])`,
        [createdTopicIds],
      );
    }
    const qaTopic = await createTopic({
      actor: authorUser,
      input: {
        title: `问答主题编辑采纳 ${tag}`,
        body: "请问 PostgreSQL 并发分配楼层号如何保证唯一无重号？",
        categoryId: qaCategoryId,
        tagIds: [],
        aiAssisted: false,
      },
    });
    createdTopicIds.push(qaTopic.id);

    const bumpBeforeRes = await migrationPool.query<{ last_bump_at: Date }>(
      `SELECT "last_bump_at" FROM "topics" WHERE "id" = $1`,
      [qaTopic.id],
    );
    const bumpBefore = bumpBeforeRes.rows[0]!.last_bump_at.getTime();

    // 30 分钟内自改 -> 直接生效且不顶帖
    const edited = await updateTopic({
      actor: authorUser,
      topicId: qaTopic.id,
      input: { title: `问答主题已更新 ${tag}` },
      ifMatchHeader: `"${qaTopic.version}"`,
      now: new Date(Date.now() + 5 * 60 * 1000),
    });
    expect(edited.version).toBe(2);
    expect(edited.status).toBe("published");

    const bumpAfterRes = await migrationPool.query<{ last_bump_at: Date }>(
      `SELECT "last_bump_at" FROM "topics" WHERE "id" = $1`,
      [qaTopic.id],
    );
    expect(bumpAfterRes.rows[0]!.last_bump_at.getTime()).toBe(bumpBefore);

    // 回拨超过 30 分钟后再次编辑 -> 进 pending_review，前台仍展示旧标题
    await migrationPool.query(
      `UPDATE "topics" SET "published_at" = now() - interval '60 minutes' WHERE "id" = $1`,
      [qaTopic.id],
    );
    const reviewEdit = await updateTopic({
      actor: authorUser,
      topicId: qaTopic.id,
      input: { title: `超过窗口待审新标题 ${tag}` },
      ifMatchHeader: `"${edited.version}"`,
    });
    expect(reviewEdit.status).toBe("pending_review");

    const stillOld = await getTopicDetail({ topicId: qaTopic.id, viewer: { id: null, role: "guest" } });
    expect(stillOld.title).toBe(`问答主题已更新 ${tag}`);

    const revRows = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "revisions" WHERE "topic_id" = $1 AND "status" = 'pending_review'`,
      [qaTopic.id],
    );
    expect(revRows.rows.length).toBe(1);

    // 添加他人回答 -> 禁止撤回整帖
    const reply = await createComment({
      actor: otherUser,
      topicId: qaTopic.id,
      input: { body: "在事务内对主题行执行 FOR UPDATE 并原子递增 last_floor。", aiAssisted: false },
    });
    await expect(
      withdrawTopic({ actor: authorUser, topicId: qaTopic.id }),
    ).rejects.toMatchObject({ code: "TOPIC_ACTIVITY_CONFLICT" });

    // 采纳他人回答 -> 验证信誉 +5 -> 清空信誉 -5 -> 再采纳 +5 -> 版主隐藏该回答后自动清空 accepted_id 且信誉逆回 -5
    const repBeforeRes = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [otherUser.id],
    );
    const repBefore = repBeforeRes.rows[0]!.reputation;

    const accepted = await acceptTopicAnswer({
      actor: authorUser,
      topicId: qaTopic.id,
      commentId: reply.id,
      ifMatchHeader: `"${stillOld.version}"`,
      requestId: "req_test_accept_1",
    });
    expect(accepted.version).toBeGreaterThan(stillOld.version);

    const repAfterAcceptRes = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [otherUser.id],
    );
    expect(repAfterAcceptRes.rows[0]!.reputation).toBe(repBefore + 5);

    const clearedByOp = await acceptTopicAnswer({
      actor: authorUser,
      topicId: qaTopic.id,
      ifMatchHeader: `"${accepted.version}"`,
      requestId: "req_test_accept_clear",
    });
    const repAfterClearRes = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [otherUser.id],
    );
    expect(repAfterClearRes.rows[0]!.reputation).toBe(repBefore);

    const reAccepted = await acceptTopicAnswer({
      actor: authorUser,
      topicId: qaTopic.id,
      commentId: reply.id,
      ifMatchHeader: `"${clearedByOp.version}"`,
      requestId: "req_test_accept_2",
    });
    const repAfterReAcceptRes = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [otherUser.id],
    );
    expect(repAfterReAcceptRes.rows[0]!.reputation).toBe(repBefore + 5);
    expect(reAccepted.version).toBeGreaterThan(clearedByOp.version);

    const hiddenResult = await moderateCommentVisibility({
      commentId: reply.id,
      action: "hide",
      reason: "test_hide",
    });
    expect(hiddenResult.clearedAccepted).toBe(true);

    const repAfterHideRes = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [otherUser.id],
    );
    expect(repAfterHideRes.rows[0]!.reputation).toBe(repBefore);

    const repEventsRes = await migrationPool.query<{ delta: number }>(
      `SELECT "delta" FROM "reputation_events" WHERE "user_id" = $1 AND "source_key" LIKE $2 ORDER BY "id" ASC`,
      [otherUser.id, `accept:${qaTopic.id}:${reply.id}:%`],
    );
    expect(repEventsRes.rows.map((r) => r.delta)).toEqual([5, -5, 5, -5]);

    const clearedDetail = await getTopicDetail({ topicId: qaTopic.id, viewer: { id: null, role: "guest" } });
    expect(clearedDetail.acceptedId).toBeNull();

    // 锁帖拒回复
    await migrationPool.query(`UPDATE "topics" SET "locked" = true WHERE "id" = $1`, [qaTopic.id]);
    await expect(
      createComment({
        actor: otherUser,
        topicId: qaTopic.id,
        input: { body: "锁定后试图回复", aiAssisted: false },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 无回复主题可直接撤回（先模拟发帖冷却已过）
    await migrationPool.query(
      `UPDATE "topics" SET "created_at" = now() - interval '2 minutes' WHERE "id" = ANY($1::bigint[])`,
      [createdTopicIds],
    );
    const emptyTopic = await createTopic({
      actor: authorUser,
      input: {
        title: `无回复可撤回主题 ${tag}`,
        body: "这是一篇没有回复可以直接撤回的测试主题。",
        categoryId: generalCategoryId,
        tagIds: [],
        aiAssisted: false,
      },
    });
    createdTopicIds.push(emptyTopic.id);
    const withdrawn = await withdrawTopic({ actor: authorUser, topicId: emptyTopic.id });
    expect(withdrawn.ok).toBe(true);
    await expect(
      getTopicDetail({ topicId: emptyTopic.id, viewer: { id: null, role: "guest" } }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("M4-06 100 独立用户并发回复无重号 + 删除 #30 + #31 稳居第 2 页 + 待审通过才取号", async () => {
    // 模拟真实发帖/回复冷却间隔已过
    if (createdTopicIds.length > 0) {
      await migrationPool.query(
        `UPDATE "topics" SET "created_at" = now() - interval '2 minutes' WHERE "id" = ANY($1::bigint[])`,
        [createdTopicIds],
      );
    }
    await migrationPool.query(
      `UPDATE "comments" SET "created_at" = now() - interval '2 minutes' WHERE "author_id" = $1`,
      [otherUser.id],
    );
    const topic = await createTopic({
      actor: authorUser,
      input: {
        title: `百人并发抢楼测试 ${tag}`,
        body: "用来验证高并发原子楼号分配与固定分页区间。",
        categoryId: generalCategoryId,
        tagIds: [],
        aiAssisted: false,
      },
    });
    createdTopicIds.push(topic.id);

    // 批量插入 100 个独立测试用户（单条 SQL，避免串行往返）
    const usernames = Array.from({ length: 100 }, (_, idx) => `${tag}_u${idx + 1}`.slice(0, 24));
    const emails = Array.from({ length: 100 }, (_, idx) => `${tag}_u${idx + 1}@example.invalid`);
    const names = Array.from({ length: 100 }, (_, idx) => `并发用户_${idx + 1}`);
    const uRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch",
          "sandbox_until", "reputation", "received_likes", "created_at")
       SELECT unnest($1::text[]), unnest($2::text[]), unnest($2::text[]), unnest($3::text[]),
              'user', 'active', 0, now() - interval '10 days', 80, 3, now() - interval '10 days'
       RETURNING "id"::text`,
      [usernames, emails, names],
    );
    const commenters: AuthActor[] = uRes.rows.map((r) => {
      createdUserIds.push(r.id);
      return { id: r.id, role: "user", status: "active", mfaEnabled: false };
    });

    // 并发 100 条回复（PostgreSQL 事务锁主题行排队原子取号）
    const results = await Promise.all(
      commenters.map((actor, idx) =>
        createComment({
          actor,
          topicId: topic.id,
          input: { body: `并发测试回复 #${idx + 1}`, aiAssisted: false },
        }),
      ),
    );

    const floors = results.map((r) => r.floor!).sort((a, b) => a - b);
    expect(floors).toHaveLength(100);
    expect(floors[0]).toBe(1);
    expect(floors[99]).toBe(100);
    expect(new Set(floors).size).toBe(100);

    // 定位第 30 楼作者并撤回 #30
    const floor30Result = results.find((r) => r.floor === 30)!;
    const floor30Author = commenters[results.indexOf(floor30Result)]!;
    const del30 = await withdrawComment({ actor: floor30Author, commentId: floor30Result.id });
    expect(del30.ok).toBe(true);

    // 第 1 页 #30 留占位；第 2 页首条稳居 #31！
    const p1 = await listTopicCommentsWithSummary({
      topicId: topic.id,
      page: 1,
      viewer: { id: null, role: "guest" },
    });
    const item30 = p1.items.find((x) => x.floor === 30);
    expect(item30).toEqual({ floor: 30, status: "withdrawn" });

    const p2 = await listTopicCommentsWithSummary({
      topicId: topic.id,
      page: 2,
      viewer: { id: null, role: "guest" },
    });
    expect(p2.floorRange).toEqual({ start: 31, end: 60 });
    expect(p2.items[0]?.floor).toBe(31);

    // 待审评论无楼号且暂不写 outbound_links，审核通过才首次取号 #101 并回填真实 /jump/{ref}
    const pending = await createComment({
      actor: otherUser,
      topicId: topic.id,
      input: { body: "这是一条先进入待审队列的回复，含外链 [参考文档](https://example.org/pending-doc)。", aiAssisted: false },
      initialStatus: "pending_review",
    });
    expect(pending.status).toBe("pending_review");
    expect(pending.floor).toBeUndefined();

    const pendingLinksBefore = await migrationPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "outbound_links" WHERE "source_type" = 'comment' AND "source_id" = $1`,
      [pending.id],
    );
    expect(pendingLinksBefore.rows[0]?.count).toBe("0");

    const approved = await publishPendingComment({ commentId: pending.id });
    expect(approved.status).toBe("published");
    expect(approved.floor).toBe(101);
    expect(approved.location).toBe(`/t/${topic.id}?page=4#floor-101`);

    const pendingLinkRes = await migrationPool.query<{ ref: string; sealed_url: string; state: string }>(
      `SELECT "ref", "sealed_url", "state" FROM "outbound_links" WHERE "source_type" = 'comment' AND "source_id" = $1`,
      [pending.id],
    );
    expect(pendingLinkRes.rows).toHaveLength(1);
    const pendingRef = pendingLinkRes.rows[0]!.ref;
    expect(pendingLinkRes.rows[0]!.state).toBe("active");
    expect(decryptEnvelope(pendingLinkRes.rows[0]!.sealed_url, `outbound_link:${pendingRef}`)).toBe("https://example.org/pending-doc");

    const approvedRow = await migrationPool.query<{ body_html: string }>(
      `SELECT "body_html" FROM "comments" WHERE "id" = $1`,
      [pending.id],
    );
    expect(approvedRow.rows[0]?.body_html).toContain(`href="/jump/${pendingRef}"`);
    expect(approvedRow.rows[0]?.body_html).not.toContain("data-outbound-token=");

    // 兼容性测试：button 模式活动传 participation 返回 ENTRY_METHOD_MISMATCH（临时开启 giveaways 开关对齐生产默认关闭保护）
    const existingFeat = await migrationPool.query<{ id: string; value: unknown }>(
      `SELECT "id"::text, "value" FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    );
    const savedFeat = existingFeat.rows[0]
      ? { existed: true as const, id: existingFeat.rows[0].id, value: existingFeat.rows[0].value }
      : { existed: false as const };
    try {
      if (savedFeat.existed) {
        const val =
          savedFeat.value && typeof savedFeat.value === "object"
            ? (savedFeat.value as Record<string, unknown>)
            : {};
        await migrationPool.query(
          `UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`,
          [savedFeat.id, JSON.stringify({ ...val, giveaways: true, memberGiveaways: true })],
        );
      } else {
        await migrationPool.query(
          `INSERT INTO "settings" ("config_key", "value", "state", "revision")
           VALUES ('features', '{"giveaways":true,"memberGiveaways":true}'::jsonb, 'published', 1)`,
        );
      }
      const gaRes = await migrationPool.query<{ id: string }>(
        `INSERT INTO "giveaways"
           ("owner_id", "title", "description", "entry_mode", "result_visibility", "topic_id", "state",
            "starts_at", "closes_at", "draw_at", "max_entries", "minimum", "official", "allow_op", "rules_snapshot")
         VALUES ($1, '测试按钮抽奖', 'desc', 'button', 'masked', $2, 'open',
                 now() - interval '1 hour', now() + interval '1 day', now() + interval '2 days', 100, 1, false, false, '{}'::jsonb)
         RETURNING "id"::text`,
        [authorUser.id, topic.id],
      );
      createdGiveawayIds.push(gaRes.rows[0]!.id);
      await expect(
        createComment({
          actor: otherUser,
          topicId: topic.id,
          input: {
            body: "试图在按钮模式抽奖里走评论报名",
            aiAssisted: false,
            participation: {
              giveawayId: gaRes.rows[0]!.id,
              rulesRevision: 1,
              accept: true,
              eligible: true,
            },
          },
        }),
      ).rejects.toMatchObject({ code: "ENTRY_METHOD_MISMATCH" });
    } finally {
      if (savedFeat.existed) {
        await migrationPool.query(
          `UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`,
          [savedFeat.id, JSON.stringify(savedFeat.value ?? {})],
        );
      } else {
        await migrationPool.query(
          `DELETE FROM "settings" WHERE "config_key" = 'features' AND "state" = 'published'`,
        );
      }
    }
  }, 30_000);
});
