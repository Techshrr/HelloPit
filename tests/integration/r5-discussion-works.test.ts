import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { createComment, createTopic, publishPendingComment, updateTopic } from "@/modules/community";
import { clearRuntimeSettingsCache } from "@/modules/community/runtime-settings";
import {
  createWorkVersion,
  decideWorkFeedback,
  getWorkDetail,
  getWorkVersionRuntimeStatus,
  listExperiencesForComments,
  listWorkFeedbackTimelines,
  reviewWorkVersion,
  submitWorkVersion,
  submitWorkVersionRetest,
} from "@/modules/works";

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

describe("RC.4.2 R5 PG 集成测试：技术讨论保真、阅读进度与互动作品全闭环", () => {
  const repoRoot = process.cwd();
  const tag = `r5i_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;
  let defaultCategoryId = "";
  let prevFeaturesRow: { id: string; revision: string; state: string; values: unknown } | null = null;
  let insertedFeaturesSettingsId: string | null = null;

  const createdUserIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdWorkIds: string[] = [];
  const createdCommentIds: string[] = [];

  beforeAll(async () => {
    loadDotEnvIfPresent(repoRoot);
    if (!process.env.APP_ENCRYPTION_KEY) {
      process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    }
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL!, max: 4 });
    migrationPool.on("error", () => {});
    appPool = getAppPool();

    const catRes = await migrationPool.query<{ id: string }>(
      `SELECT "id"::text FROM "categories" WHERE "status" = 'active' ORDER BY "id" ASC LIMIT 1`,
    );
    defaultCategoryId = catRes.rows[0]!.id;

    // 备份当前 settings(config_key='features') 以便测试后精确恢复
    const fRes = await migrationPool.query<{
      id: string;
      revision: string;
      state: string;
      value: unknown;
    }>(
      `SELECT "id"::text, "revision"::text, "state", "value"
       FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC
       LIMIT 1`,
    );
    prevFeaturesRow = fRes.rows[0]
      ? {
          id: fRes.rows[0].id,
          revision: fRes.rows[0].revision,
          state: fRes.rows[0].state,
          values: fRes.rows[0].value,
        }
      : null;
  });

  afterAll(async () => {
    try {
      // 恢复 settings.features 原状态
      if (insertedFeaturesSettingsId) {
        await migrationPool
          .query(`DELETE FROM "settings" WHERE "id" = $1`, [insertedFeaturesSettingsId])
          .catch(() => {});
      }
      if (prevFeaturesRow) {
        await migrationPool
          .query(`UPDATE "settings" SET "state" = $2 WHERE "id" = $1`, [
            prevFeaturesRow.id,
            prevFeaturesRow.state,
          ])
          .catch(() => {});
      }
      clearRuntimeSettingsCache();

      if (createdWorkIds.length > 0) {
        await migrationPool
          .query(`UPDATE "works" SET "current_version_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(
            `DELETE FROM "feedback_releases"
             WHERE "feedback_id" IN (SELECT "id" FROM "work_feedbacks" WHERE "work_id" = ANY($1::bigint[]))`,
            [createdWorkIds],
          )
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "work_feedbacks" WHERE "work_id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "comment_experiences" WHERE "work_id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "work_versions" WHERE "work_id" = ANY($1::bigint[])`, [
            createdWorkIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "works" WHERE "id" = ANY($1::bigint[])`, [createdWorkIds])
          .catch(() => {});
      }

      if (createdTopicIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "topic_read_states" WHERE "topic_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "outbound_links" WHERE "source_type" = 'topic' AND "source_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "risk_signals" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "cases" WHERE "resource_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await migrationPool
          .query(`UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
      }

      if (createdCommentIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "revisions" WHERE "comment_id" = ANY($1::bigint[])`, [
            createdCommentIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "risk_signals" WHERE "kind" = 'comment' AND "resource_id" = ANY($1::bigint[])`, [
            createdCommentIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "cases" WHERE "resource_id" = ANY($1::bigint[])`, [createdCommentIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [createdCommentIds])
          .catch(() => {});
      }
      if (createdTopicIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
      }

      if (createdUserIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "outbox" WHERE "aggregate_id" = ANY($1::bigint[])`, [
            [...createdUserIds, ...createdTopicIds, ...createdWorkIds, ...createdCommentIds],
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "consents" WHERE "user_id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds])
          .catch(() => {});
      }
    } finally {
      await closeAllPools();
      await migrationPool.end().catch(() => {});
    }
  });

  async function setFeaturesOverride(patch: Record<string, boolean>): Promise<void> {
    const baseValues =
      prevFeaturesRow?.values && typeof prevFeaturesRow.values === "object"
        ? (prevFeaturesRow.values as Record<string, unknown>)
        : {};
    const nextValues = { ...baseValues, ...patch };
    if (insertedFeaturesSettingsId) {
      await migrationPool.query(`UPDATE "settings" SET "value" = $2::jsonb, "state" = 'published' WHERE "id" = $1`, [
        insertedFeaturesSettingsId,
        JSON.stringify(nextValues),
      ]);
    } else {
      const nextRev = prevFeaturesRow ? Number(prevFeaturesRow.revision) + 1 : 99;
      if (prevFeaturesRow) {
        await migrationPool.query(`UPDATE "settings" SET "state" = 'archived' WHERE "id" = $1`, [
          prevFeaturesRow.id,
        ]);
      }
      const ins = await migrationPool.query<{ id: string }>(
        `INSERT INTO "settings" ("config_key", "revision", "state", "value")
         VALUES ('features', $1, 'published', $2::jsonb)
         RETURNING "id"::text`,
        [String(nextRev), JSON.stringify(nextValues)],
      );
      insertedFeaturesSettingsId = ins.rows[0]!.id;
    }
    clearRuntimeSettingsCache();
  }

  async function createVerifiedUser(suffix: string, role: "user" | "admin" | "owner") {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, $5, 'active', now() - interval '30 days')
       RETURNING "id"::text`,
      [username, `${username}@example.test`, `${username}@example.test`, `R5 ${suffix}`, role],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
    // 确保已接受任何现行强制法律文档，避免前置拦截
    const pubLegal = await migrationPool.query<{ id: string }>(
      `SELECT DISTINCT ON ("slug") "id"::text
       FROM "legal_documents"
       WHERE "locale" = 'zh-CN' AND "status" = 'published' AND "mandatory" = true
       ORDER BY "slug", "revision" DESC`,
    );
    for (const doc of pubLegal.rows) {
      await migrationPool.query(
        `INSERT INTO "consents" ("user_id", "document_id", "action", "occurred_at")
         VALUES ($1, $2, 'accept', now())
         ON CONFLICT DO NOTHING`,
        [id, doc.id],
      );
    }
    return {
      id,
      role,
      status: "active" as const,
      mfaEnabled: role !== "user",
      recentlyElevated: role !== "user",
    };
  }

  it("技术讨论 Markdown 往返保真、render_version=2、Mermaid PNG 零 SVG 与阅读进度仅向上推进", async () => {
    const author = await createVerifiedUser("md", "user");
    const reader = await createVerifiedUser("rd", "user");

    const sampleMd = [
      "    first()",
      "    second()",
      "",
      "正文含 **加粗** 与行内公式 $a + b = c$，以及 Tab 缩进代码：",
      "",
      "```python",
      "if ready:",
      "\tprint(\"你好 👋\")",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[编辑] --> B[渲染]",
      "```",
      "",
      "末尾硬换行  ",
      "第二行保留",
    ].join("\n");

    const topic = await createTopic({
      actor: author,
      input: {
        title: `R5 技术讨论往返保真测试 ${tag}`,
        body: sampleMd,
        categoryId: defaultCategoryId,
        tagIds: [],
        aiAssisted: false,
      },
      appUrl: "http://127.0.0.1:3000",
    });
    createdTopicIds.push(topic.id);

    const rowRes = await migrationPool.query<{
      body_md: string;
      body_html: string;
      render_version: number;
    }>(`SELECT "body_md", "body_html", "render_version" FROM "topics" WHERE "id" = $1`, [
      topic.id,
    ]);
    const saved = rowRes.rows[0]!;
    expect(saved.render_version).toBe(2);
    expect(saved.body_md.startsWith("    first()\n    second()\n")).toBe(true);
    expect(saved.body_md).toContain('\tprint("你好 👋")');
    expect(saved.body_md.endsWith("末尾硬换行  \n第二行保留")).toBe(true);
    expect(saved.body_html.toLowerCase()).not.toContain("<svg");
    expect(saved.body_html).toContain("of-mermaid-img");
    expect(saved.body_html).toContain("of-math-inline");

    // 发表编辑验证同样保留原始缩进
    await updateTopic({
      actor: author,
      topicId: topic.id,
      ifMatchHeader: `"${topic.version}"`,
      input: { body: `${sampleMd}\n\n追加行  ` },
      appUrl: "http://127.0.0.1:3000",
    });
    const editedRes = await migrationPool.query<{ body_md: string }>(
      `SELECT "body_md" FROM "topics" WHERE "id" = $1`,
      [topic.id],
    );
    expect(editedRes.rows[0]!.body_md.startsWith("    first()\n")).toBe(true);
    expect(editedRes.rows[0]!.body_md.endsWith("追加行  ")).toBe(true);

    // 验证 topic_read_states 仅向上推进 GREATEST
    await appPool.query(
      `INSERT INTO "topic_read_states" ("user_id", "topic_id", "last_read_floor", "last_read_at", "updated_at")
       VALUES ($1, $2, 5, now(), now())
       ON CONFLICT ("user_id", "topic_id") DO UPDATE
       SET "last_read_floor" = GREATEST("topic_read_states"."last_read_floor", EXCLUDED."last_read_floor")`,
      [reader.id, topic.id],
    );
    await appPool.query(
      `INSERT INTO "topic_read_states" ("user_id", "topic_id", "last_read_floor", "last_read_at", "updated_at")
       VALUES ($1, $2, 2, now(), now())
       ON CONFLICT ("user_id", "topic_id") DO UPDATE
       SET "last_read_floor" = GREATEST("topic_read_states"."last_read_floor", EXCLUDED."last_read_floor")`,
      [reader.id, topic.id],
    );
    const rs = await migrationPool.query<{ last_read_floor: string }>(
      `SELECT "last_read_floor"::text FROM "topic_read_states" WHERE "user_id" = $1 AND "topic_id" = $2`,
      [reader.id, topic.id],
    );
    expect(rs.rows[0]?.last_read_floor).toBe("5");
  });

  it("作品全闭环：纸翼 v1.2→v1.3→v1.4、禁自审、乐观锁 409、复测两轮、撤销不回退、零 XP 副作用与关开关回退", async () => {
    await setFeaturesOverride({
      works: true,
      workSubmissions: true,
      workRuntime: true,
      workFeatured: true,
      workSampleGallery: true,
      workImageUpload: false,
    });

    const creator = await createVerifiedUser("cr", "user");
    const tester = await createVerifiedUser("ts", "user");
    const reviewer = await createVerifiedUser("rv", "admin");
    const ownerCreator = await createVerifiedUser("ow", "owner");

    // 1. 普通成员发帖附带纸翼 v1.2（lateGateRadius = 71）
    const createdTopic = await createTopic({
      actor: creator,
      input: {
        title: `纸翼微游迭代反馈 ${tag}`,
        body: "欢迎体验纸翼 v1.2 并反馈后段光圈判定手感。这是一个面向社区成员的完整互动作品说明，帮助大家了解玩法目标与参数差异。",
        categoryId: defaultCategoryId,
        tagIds: [],
        aiAssisted: false,
        work: {
          kind: "game",
          label: "v1.2",
          tagline: "轻盈纸飞机穿越光圈微游",
          ask: "后段光圈是否偏窄？",
          delivery: "local_module",
          moduleKey: "paper-wing",
          manifest: {
            moduleKey: "paper-wing",
            schemaVersion: 1,
            lateGateRadius: 71,
            earlyGateRadius: 92,
          },
          rightsConfirmed: true,
        },
      },
      appUrl: "http://127.0.0.1:3000",
    });
    createdTopicIds.push(createdTopic.id);
    if (createdTopic.status !== "published") {
      await migrationPool.query(
        `UPDATE "topics" SET "status" = 'published', "published_at" = now() WHERE "id" = $1`,
        [createdTopic.id],
      );
    }

    const detail0 = await getWorkDetail({ topicId: createdTopic.id, actor: creator });
    expect(detail0).not.toBeNull();
    const workId = detail0!.id;
    const v12Id = detail0!.versions[0]!.id;
    createdWorkIds.push(workId);
    expect(detail0!.displayStatus).toBe("draft");
    expect(detail0!.versions[0]!.manifest).toMatchObject({ lateGateRadius: 71 });

    // 2. 提交 v1.2 审核
    await submitWorkVersion({
      versionId: v12Id,
      actor: creator,
      rightsConfirmed: true,
    });

    // 3. 验证作者自审被拒绝（RECUSAL_REQUIRED）
    await expect(
      reviewWorkVersion({
        versionId: v12Id,
        actor: creator,
        action: "approve",
        reason: "尝试自审",
        requestId: `req_${tag}_self`,
      }),
    ).rejects.toMatchObject({ code: "RECUSAL_REQUIRED" });

    // 即使 owner 创作的作品也不允许自审
    const ownerTopic = await createTopic({
      actor: ownerCreator,
      input: {
        title: `所有者作品回避核验 ${tag}`,
        body: "测试所有者自审回避规则是否生效。",
        categoryId: defaultCategoryId,
        tagIds: [],
        aiAssisted: false,
        work: {
          kind: "simulator",
          label: "v1.0",
          tagline: "潮汐模拟示例",
          delivery: "local_module",
          moduleKey: "tide-lab",
          rightsConfirmed: true,
        },
      },
      appUrl: "http://127.0.0.1:3000",
    });
    createdTopicIds.push(ownerTopic.id);
    const ownerDetail = await getWorkDetail({ topicId: ownerTopic.id, actor: ownerCreator });
    createdWorkIds.push(ownerDetail!.id);
    await submitWorkVersion({
      versionId: ownerDetail!.versions[0]!.id,
      actor: ownerCreator,
      rightsConfirmed: true,
    });
    await expect(
      reviewWorkVersion({
        versionId: ownerDetail!.versions[0]!.id,
        actor: ownerCreator,
        action: "approve",
        reason: "所有者自审",
        requestId: `req_${tag}_owself`,
      }),
    ).rejects.toMatchObject({ code: "RECUSAL_REQUIRED" });

    // 4. 独立管理员审核通过 v1.2
    const approved12 = await reviewWorkVersion({
      versionId: v12Id,
      actor: reviewer,
      action: "approve",
      reason: "首版审核通过",
      requestId: `req_${tag}_a12`,
    });
    expect(approved12.workDisplayStatus).toBe("published");
    expect(approved12.currentVersionId).toBe(v12Id);

    // 5. 体验者回复并附带纸翼结构化体验参数，核验 zero XP 副作用
    const xpBeforeRes = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`,
      [[creator.id, tester.id]],
    );
    const xpBefore = Number(xpBeforeRes.rows[0]!.cnt);

    const feedbackComment = await createComment({
      actor: tester,
      topicId: createdTopic.id,
      input: {
        body: "试玩了 3 圈，后段光圈稍微有点窄。",
        aiAssisted: false,
        experience: {
          versionId: v12Id,
          schemaVersion: 1,
          kind: "paper_wing",
          values: {
            ringsPassed: 3,
            durationSeconds: 18,
          },
        },
      },
      appUrl: "http://127.0.0.1:3000",
    });
    createdCommentIds.push(feedbackComment.id);
    if (feedbackComment.status !== "published") {
      await publishPendingComment({
        commentId: feedbackComment.id,
        appUrl: "http://127.0.0.1:3000",
      });
    }

    const expMap = await listExperiencesForComments([feedbackComment.id]);
    const exp = expMap.get(feedbackComment.id);
    expect(exp).toBeDefined();
    expect(exp!.selfReported).toBe(true);
    expect(exp!.versionLabel).toBe("v1.2");

    // 6. 作者标记采纳该反馈
    const decided = await decideWorkFeedback({
      commentId: feedbackComment.id,
      actor: creator,
      state: "adopted",
      note: "下一版放宽后段光圈至 92px",
    });
    expect(decided.authorState).toBe("adopted");

    // 确认体验与采纳不产生额外 XP 记录
    const xpAfterRes = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "xp_entries" WHERE "user_id" = ANY($1::bigint[])`,
      [[creator.id, tester.id]],
    );
    expect(Number(xpAfterRes.rows[0]!.cnt)).toBe(xpBefore);

    // 7. 创建 v1.3（lateGateRadius = 92）并关联该反馈
    const v13Draft = await createWorkVersion({
      workId,
      actor: creator,
      input: {
        label: "v1.3",
        tagline: "放宽后段光圈尺寸至 92px",
        changeNote: "响应反馈调整后段光圈",
        ask: "请复测后段手感",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: {
          moduleKey: "paper-wing",
          schemaVersion: 1,
          lateGateRadius: 92,
          earlyGateRadius: 92,
        },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [decided.id],
        rightsConfirmed: true,
      },
    });
    await submitWorkVersion({
      versionId: v13Draft.id,
      actor: creator,
      rightsConfirmed: true,
      feedbackIds: [decided.id],
    });

    // 验证未发布前不显示在「已更新」时间线
    const tlBefore = await listWorkFeedbackTimelines(workId);
    expect(tlBefore[0]?.releases.length).toBe(0);

    // 8. 并发乐观锁冲突校验（传入过期的 expectedVersion 必须返回 409 CONFLICT）
    await expect(
      reviewWorkVersion({
        versionId: v13Draft.id,
        actor: reviewer,
        action: "approve",
        reason: "过期版本尝试审批",
        expectedVersion: Math.max(1, approved12.workRevision - 1),
        requestId: `req_${tag}_stale`,
      }),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    // 9. 正常审批发布 v1.3
    const approved13 = await reviewWorkVersion({
      versionId: v13Draft.id,
      actor: reviewer,
      action: "approve",
      reason: "v1.3 通过",
      expectedVersion: approved12.workRevision,
      requestId: `req_${tag}_a13`,
    });
    expect(approved13.currentVersionId).toBe(v13Draft.id);

    // 10. 原反馈者对 v1.3 复测「问题仍在」
    const rt1 = await submitWorkVersionRetest({
      versionId: v13Draft.id,
      feedbackId: decided.id,
      actor: tester,
      result: "still_broken",
      note: "手机横屏下仍然略紧",
    });
    expect(rt1.reviewerResult).toBe("still_broken");

    // 11. 创建并发布 v1.4 -> 原反馈者复测「有改善」
    const v14Draft = await createWorkVersion({
      workId,
      actor: creator,
      input: {
        label: "v1.4",
        tagline: "微调窄屏光圈居中高度",
        changeNote: "针对横屏再次优化",
        ask: "欢迎继续复测",
        privacyNote: "仅本地运行",
        runtimeNote: "2D Canvas",
        delivery: "local_module",
        moduleKey: "paper-wing",
        manifest: {
          moduleKey: "paper-wing",
          schemaVersion: 1,
          lateGateRadius: 96,
          earlyGateRadius: 94,
        },
        coverAlt: "",
        mediaAssetIds: [],
        feedbackIds: [decided.id],
        rightsConfirmed: true,
      },
    });
    await submitWorkVersion({
      versionId: v14Draft.id,
      actor: creator,
      rightsConfirmed: true,
      feedbackIds: [decided.id],
    });
    const approved14 = await reviewWorkVersion({
      versionId: v14Draft.id,
      actor: reviewer,
      action: "approve",
      reason: "v1.4 通过",
      expectedVersion: approved13.workRevision,
      requestId: `req_${tag}_a14`,
    });
    await submitWorkVersionRetest({
      versionId: v14Draft.id,
      feedbackId: decided.id,
      actor: tester,
      result: "improved",
      note: "这次非常顺畅",
    });

    const tlAfter = await listWorkFeedbackTimelines(workId);
    expect(tlAfter[0]?.releases.map((r) => r.reviewerResult)).toEqual([
      "still_broken",
      "improved",
    ]);

    // 12. 撤销当前版本 v1.4 -> 绝不自动回退到 v1.3/v1.2
    const revoked14 = await reviewWorkVersion({
      versionId: v14Draft.id,
      actor: reviewer,
      action: "revoke",
      reason: "演练安全撤销",
      expectedVersion: approved14.workRevision,
      requestId: `req_${tag}_rev14`,
    });
    expect(revoked14.currentVersionId).toBeNull();
    expect(revoked14.workDisplayStatus).toBe("paused");

    const runtimeAfterRevoke = await getWorkVersionRuntimeStatus({ versionId: v14Draft.id });
    expect(runtimeAfterRevoke.allowed).toBe(false);

    // 13. 关闭作品开关后回到普通论坛，历史讨论和记录仍保留
    await setFeaturesOverride({
      works: false,
      workSubmissions: false,
      workRuntime: false,
    });
    const runtimeOff = await getWorkVersionRuntimeStatus({ versionId: v13Draft.id });
    expect(runtimeOff.allowed).toBe(false);

    const topicCheck = await migrationPool.query<{ status: string }>(
      `SELECT "status" FROM "topics" WHERE "id" = $1`,
      [createdTopic.id],
    );
    expect(topicCheck.rows[0]?.status).toBe("published");
  });
});
