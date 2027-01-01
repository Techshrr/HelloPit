import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SubmitWorkVersionRequestSchema } from "@/contracts/works";
import { closeAllPools, getAppPool } from "@/db/client";
import { encryptEnvelope } from "@/lib/crypto";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import type { AuthActor } from "@/modules/identity/authorize";
import {
  createWorkDraftForTopic,
  createWorkVersion,
  decideWorkFeedback,
  reviewWorkVersion,
  submitWorkVersion,
  submitWorkVersionRetest,
} from "@/modules/works";
import { createWorkMediaScanConsumer } from "@/worker/jobs/work-media-scan";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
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

describe("R5.2 03 PG 集成测试：草稿提审失败后重试（策略 B 精确集合替换与通知一致性）", () => {
  const repoRoot = process.cwd();
  const tag = `r52retry_${crypto.randomBytes(4).toString("hex")}`;
  const origin = "https://community.example.org";
  const savedAppUrl = process.env.APP_URL;

  let migrationPool: Pool;
  let prevFeaturesRow: { id: string; state: string } | null = null;
  let insertedFeaturesSettingsId: string | null = null;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCommentIds: string[] = [];
  const createdWorkIds: string[] = [];
  const createdWorkVersionIds: string[] = [];

  let authorActor!: AuthActor;
  let reviewerActor!: AuthActor;
  let memberAActor!: AuthActor;
  let memberBActor!: AuthActor;
  let categoryId = "";
  let topicId = "";
  let workId = "";
  let feedbackAId = "";
  let feedbackBId = "";
  let latestWorkRevision = 1;

  async function createUser(
    suffix: string,
    role: "user" | "admin",
  ): Promise<AuthActor> {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const email = `${tag}_${suffix}@example.invalid`;
    const mfaEnabled = role === "admin";
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "display_name", "role", "status",
          "reputation", "sandbox_until", "password_hash")
       VALUES ($1, $2, $3, $4, $5, 'active', 200, now() - interval '30 days', 'test_hash')
       RETURNING "id"::text`,
      [username, email, email, `R52_${suffix}`, role],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    if (mfaEnabled) {
      const sealedMfa = encryptEnvelope("JBSWY3DPEHPK3PXP", `mfa:${id}`).envelope;
      await migrationPool.query(
        `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
         VALUES ($1, $2, 0, now())`,
        [id, sealedMfa],
      );
    }
    return {
      id,
      role,
      status: "active",
      mfaEnabled,
      recentlyElevated: true,
    };
  }

  async function readReleaseFeedbackIds(versionId: string): Promise<string[]> {
    const res = await migrationPool.query<{ feedback_id: string }>(
      `SELECT "feedback_id"::text
       FROM "feedback_releases"
       WHERE "work_version_id" = $1
       ORDER BY "feedback_id" ASC`,
      [versionId],
    );
    return res.rows.map((r) => r.feedback_id);
  }

  async function runVersionPublishedConsumer(versionId: string, versionLabel: string) {
    const consumer = createWorkMediaScanConsumer({
      pool: migrationPool,
      now: () => new Date(),
    });
    const controller = new AbortController();
    await consumer.handler({
      consumer: "work_media",
      signal: controller.signal,
      event: {
        id: "0",
        eventKey: `work.version_published:${workId}:${versionId}:test`,
        kind: "work.version_published",
        aggregateId: workId,
        revision: latestWorkRevision,
        payload: {
          workId,
          versionId,
          topicId,
          versionLabel,
        },
        attempts: 1,
      },
    });
  }

  async function readVersionPublishedNotifications(versionId: string): Promise<
    Array<{ recipientId: string; link: string | null }>
  > {
    const res = await migrationPool.query<{
      recipient_id: string;
      target: { link?: string };
    }>(
      `SELECT "recipient_id"::text, "target"
       FROM "notifications"
       WHERE "event_key" LIKE $1
       ORDER BY "recipient_id" ASC`,
      [`work:version_published:${workId}:${versionId}:%`],
    );
    return res.rows.map((r) => ({
      recipientId: r.recipient_id,
      link: typeof r.target?.link === "string" ? r.target.link : null,
    }));
  }

  async function approveDraft(versionId: string, label: string): Promise<void> {
    const approved = await reviewWorkVersion({
      versionId,
      actor: reviewerActor,
      action: "approve",
      reason: `审核通过 ${label}`,
      expectedVersion: latestWorkRevision,
      requestId: `req_${tag}_${label}`,
      appUrl: origin,
    });
    latestWorkRevision = approved.workRevision;
  }

  async function countVersionsByLabel(label: string): Promise<number> {
    const res = await migrationPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "work_versions" WHERE "work_id" = $1 AND "label" = $2`,
      [workId, label],
    );
    return Number(res.rows[0]!.cnt);
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    process.env.APP_URL = origin;
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!migrationUrl) throw new Error("缺少数据库环境变量");
    migrationPool = new Pool({ connectionString: migrationUrl, max: 4 });
    migrationPool.on("error", () => {});

    const fRes = await migrationPool.query<{
      id: string;
      revision: string;
      state: string;
      value: Record<string, unknown>;
    }>(
      `SELECT "id"::text, "revision"::text, "state", "value"
       FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    const baseFeatures = fRes.rows[0]?.value ?? {};
    const nextRevision = Number(fRes.rows[0]?.revision ?? "0") + 1;
    if (fRes.rows[0]) {
      prevFeaturesRow = { id: fRes.rows[0].id, state: fRes.rows[0].state };
      await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
        fRes.rows[0].id,
      ]);
    }
    const insFeat = await migrationPool.query<{ id: string }>(
      `INSERT INTO "settings" ("config_key", "revision", "state", "value")
       VALUES ('features', $1, 'published', $2::jsonb)
       RETURNING "id"::text`,
      [
        nextRevision,
        JSON.stringify({
          ...baseFeatures,
          works: true,
          workSubmissions: true,
          workRuntime: true,
          workFeatured: true,
          workSampleGallery: true,
          workImageUpload: false,
        }),
      ],
    );
    insertedFeaturesSettingsId = insFeat.rows[0]!.id;
    clearRuntimeSettingsCache();

    authorActor = await createUser("author", "user");
    reviewerActor = await createUser("reviewer", "admin");
    memberAActor = await createUser("mem_a", "user");
    memberBActor = await createUser("mem_b", "user");

    const catRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'R5.2 retry test', 'Code2', '#2563eb', 96, false, 'active')
       RETURNING "id"::text`,
      [`${tag}-cat`.replaceAll("_", "-").slice(0, 40), `R52分类_${tag}`],
    );
    categoryId = catRes.rows[0]!.id;
    createdCategoryIds.push(categoryId);

    const topicRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, '测试正文', '<p>测试正文</p>', 'discussion', 'published', now())
       RETURNING "id"::text`,
      [categoryId, authorActor.id, `R52 草稿重试测试主题 ${tag}`],
    );
    topicId = topicRes.rows[0]!.id;
    createdTopicIds.push(topicId);

    const client = await getAppPool().connect();
    let createdWork: Awaited<ReturnType<typeof createWorkDraftForTopic>>;
    try {
      await client.query("BEGIN");
      createdWork = await createWorkDraftForTopic(client, {
        topicId,
        actorId: authorActor.id!,
        draft: {
          kind: "game",
          label: "v1.0",
          tagline: "初始版本",
          changeNote: "初始发布",
          ask: "欢迎反馈",
          delivery: "local_module",
          moduleKey: "paper-wing",
          manifest: {
            moduleKey: "paper-wing",
            schemaVersion: 1,
            earlyGateRadius: 92,
            lateGateRadius: 71,
          },
          coverAlt: "",
          mediaAssetIds: [],
          rightsConfirmed: true,
        },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    workId = createdWork.workId;
    createdWorkIds.push(workId);
    createdWorkVersionIds.push(createdWork.versionId);

    await submitWorkVersion({
      versionId: createdWork.versionId,
      actor: authorActor,
      rightsConfirmed: true,
    });
    await approveDraft(createdWork.versionId, "v1.0");

    // 两位成员分别提交建议 A、建议 B 并被作者采纳
    const cARes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 1, '建议 A：调整光圈', '<p>建议 A：调整光圈</p>', 'published', now())
       RETURNING "id"::text`,
      [topicId, memberAActor.id],
    );
    const cBRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 2, '建议 B：优化配色', '<p>建议 B：优化配色</p>', 'published', now())
       RETURNING "id"::text`,
      [topicId, memberBActor.id],
    );
    createdCommentIds.push(cARes.rows[0]!.id, cBRes.rows[0]!.id);

    const fbA = await decideWorkFeedback({
      commentId: cARes.rows[0]!.id,
      actor: authorActor,
      state: "adopted",
      note: "采纳建议 A",
    });
    const fbB = await decideWorkFeedback({
      commentId: cBRes.rows[0]!.id,
      actor: authorActor,
      state: "adopted",
      note: "采纳建议 B",
    });
    feedbackAId = fbA.id;
    feedbackBId = fbB.id;
  });

  afterAll(async () => {
    try {
      if (createdWorkIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "notifications" WHERE "event_key" LIKE $1`,
          [`work:%:${workId}:%`],
        );
        await migrationPool.query(
          `DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`,
          [createdWorkIds],
        );
        await migrationPool.query(
          `DELETE FROM "audit" WHERE "target" LIKE 'work_version:%' AND "actor_id" = ANY($1::bigint[])`,
          [createdUserIds],
        );
      }
      if (createdWorkIds.length > 0) {
        await migrationPool.query(
          `UPDATE "works" SET "current_version_id" = NULL WHERE "id" = ANY($1::bigint[])`,
          [createdWorkIds],
        );
        await migrationPool.query(
          `DELETE FROM "feedback_releases" WHERE "work_version_id" = ANY($1::bigint[])`,
          [createdWorkVersionIds],
        );
        await migrationPool.query(
          `DELETE FROM "work_feedbacks" WHERE "work_id" = ANY($1::bigint[])`,
          [createdWorkIds],
        );
        await migrationPool.query(
          `DELETE FROM "work_versions" WHERE "work_id" = ANY($1::bigint[])`,
          [createdWorkIds],
        );
        await migrationPool.query(`DELETE FROM "works" WHERE "id" = ANY($1::bigint[])`, [
          createdWorkIds,
        ]);
      }
      if (createdCommentIds.length > 0) {
        await migrationPool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [
          createdCommentIds,
        ]);
      }
      if (createdTopicIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [
          createdTopicIds,
        ]);
      }
      if (createdCategoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [
          createdCategoryIds,
        ]);
      }
      if (createdUserIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`,
          [createdUserIds],
        );
        await migrationPool.query(
          `DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`,
          [createdUserIds],
        );
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [
          createdUserIds,
        ]);
      }
      if (insertedFeaturesSettingsId) {
        await migrationPool.query(`DELETE FROM "settings" WHERE "id" = $1`, [
          insertedFeaturesSettingsId,
        ]);
      }
      if (prevFeaturesRow) {
        await migrationPool.query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [
          prevFeaturesRow.id,
          prevFeaturesRow.state,
        ]);
      }
    } finally {
      clearRuntimeSettingsCache();
      process.env.APP_URL = savedAppUrl;
      await closeAllPools();
      await migrationPool.end();
    }
  });

  it("SubmitWorkVersionRequestSchema 明确区分省略（undefined）、空数组（[]）与非空数组", () => {
    const omitted = SubmitWorkVersionRequestSchema.parse({ rightsConfirmed: true });
    expect(omitted.feedbackIds).toBeUndefined();

    const cleared = SubmitWorkVersionRequestSchema.parse({
      feedbackIds: [],
      rightsConfirmed: true,
    });
    expect(cleared.feedbackIds).toEqual([]);

    const replaced = SubmitWorkVersionRequestSchema.parse({
      feedbackIds: [feedbackBId],
      rightsConfirmed: true,
    });
    expect(replaced.feedbackIds).toEqual([feedbackBId]);
  });

  it("场景 1：选 A 建草稿 -> 模拟提审失败 -> 改选 B 重试后仅关联 B 并只通知成员 B", async () => {
    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.1",
        tagline: "改选 B 场景",
        changeNote: "改为回应 B",
        ask: "请复测",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: { moduleKey: "paper-wing", schemaVersion: 1, earlyGateRadius: 92, lateGateRadius: 80 },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [feedbackAId],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackAId]);

    // 模拟首次提审失败（乐观锁不匹配）
    await expect(
      submitWorkVersion({
        versionId: draft.id,
        actor: authorActor,
        expectedVersion: draft.version + 99,
        feedbackIds: [feedbackAId],
        rightsConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackAId]);

    // 改选 B 重试提交
    await submitWorkVersion({
      versionId: draft.id,
      actor: authorActor,
      expectedVersion: draft.version,
      feedbackIds: [feedbackBId],
      rightsConfirmed: true,
    });
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackBId]);
    expect(await countVersionsByLabel("v1.1")).toBe(1);

    await approveDraft(draft.id, "v1.1");
    await runVersionPublishedConsumer(draft.id, "v1.1");
    // 重复投递一次验证幂等不产生重复通知
    await runVersionPublishedConsumer(draft.id, "v1.1");

    const notices = await readVersionPublishedNotifications(draft.id);
    expect(notices).toEqual([
      {
        recipientId: memberBActor.id!,
        link: `/t/${topicId}?versionId=${draft.id}`,
      },
    ]);
  });

  it("场景 2：选 A 建草稿 -> 模拟提审失败 -> 全取消（[]）重试后清空关联且零通知", async () => {
    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.2",
        tagline: "全取消场景",
        changeNote: "取消全部关联",
        ask: "请查看",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: { moduleKey: "paper-wing", schemaVersion: 1, earlyGateRadius: 92, lateGateRadius: 85 },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [feedbackAId],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);

    await expect(
      submitWorkVersion({
        versionId: draft.id,
        actor: authorActor,
        expectedVersion: draft.version + 99,
        feedbackIds: [],
        rightsConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    // 事务回滚后仍保持原关联 A
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackAId]);

    // 显式传空数组 [] 清空全部关联
    await submitWorkVersion({
      versionId: draft.id,
      actor: authorActor,
      expectedVersion: draft.version,
      feedbackIds: [],
      rightsConfirmed: true,
    });
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([]);
    expect(await countVersionsByLabel("v1.2")).toBe(1);

    await approveDraft(draft.id, "v1.2");
    await runVersionPublishedConsumer(draft.id, "v1.2");
    expect(await readVersionPublishedNotifications(draft.id)).toEqual([]);
  });

  it("场景 3：选 A 建草稿 -> 模拟提审失败 -> 保留 A 重试仅通知成员 A 且复测通知使用 ?versionId=", async () => {
    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.3",
        tagline: "保留 A 场景",
        changeNote: "回应 A",
        ask: "请复测 A",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: { moduleKey: "paper-wing", schemaVersion: 1, earlyGateRadius: 92, lateGateRadius: 92 },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [feedbackAId],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);

    await expect(
      submitWorkVersion({
        versionId: draft.id,
        actor: authorActor,
        expectedVersion: draft.version + 99,
        feedbackIds: [feedbackAId],
        rightsConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    await submitWorkVersion({
      versionId: draft.id,
      actor: authorActor,
      expectedVersion: draft.version,
      feedbackIds: [feedbackAId],
      rightsConfirmed: true,
    });
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackAId]);
    expect(await countVersionsByLabel("v1.3")).toBe(1);

    await approveDraft(draft.id, "v1.3");
    await runVersionPublishedConsumer(draft.id, "v1.3");
    await runVersionPublishedConsumer(draft.id, "v1.3");

    expect(await readVersionPublishedNotifications(draft.id)).toEqual([
      {
        recipientId: memberAActor.id!,
        link: `/t/${topicId}?versionId=${draft.id}`,
      },
    ]);

    // 成员 A 提交复测后，验证作者收到的复测通知同样使用 ?versionId=
    await submitWorkVersionRetest({
      versionId: draft.id,
      feedbackId: feedbackAId,
      actor: memberAActor,
      result: "improved",
      note: "已改善",
    });
    const retestNoticeRes = await migrationPool.query<{ target: { link?: string } }>(
      `SELECT "target"
       FROM "notifications"
       WHERE "event_key" = $1`,
      [`work:retest:${workId}:${draft.id}:${feedbackAId}:improved`],
    );
    expect(retestNoticeRes.rows[0]?.target?.link).toBe(`/t/${topicId}?versionId=${draft.id}`);
  });

  it("场景 4：选 A 建草稿 -> 省略 feedbackIds（undefined）提交时保持原关联 A 不变", async () => {
    const draft = await createWorkVersion({
      workId,
      actor: authorActor,
      input: {
        label: "v1.4",
        tagline: "省略字段保持原关联",
        changeNote: "保持 A",
        ask: "请复测",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: { moduleKey: "paper-wing", schemaVersion: 1, earlyGateRadius: 92, lateGateRadius: 100 },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [feedbackAId],
        rightsConfirmed: false,
      },
    });
    createdWorkVersionIds.push(draft.id);

    await submitWorkVersion({
      versionId: draft.id,
      actor: authorActor,
      expectedVersion: draft.version,
      // 显式省略 feedbackIds（undefined）
      rightsConfirmed: true,
    });
    expect(await readReleaseFeedbackIds(draft.id)).toEqual([feedbackAId]);
    expect(await countVersionsByLabel("v1.4")).toBe(1);

    await approveDraft(draft.id, "v1.4");
    await runVersionPublishedConsumer(draft.id, "v1.4");

    expect(await readVersionPublishedNotifications(draft.id)).toEqual([
      {
        recipientId: memberAActor.id!,
        link: `/t/${topicId}?versionId=${draft.id}`,
      },
    ]);
  });
});
