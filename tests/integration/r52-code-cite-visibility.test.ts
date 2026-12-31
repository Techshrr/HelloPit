import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import {
  buildCodeCiteDirective,
  computeCodeCiteDigest,
} from "@/lib/code-cite";
import {
  createComment,
  createTopic,
  moderateCommentVisibility,
  renderMarkdown,
  updateComment,
} from "@/modules/community";
import {
  extractCodeBlocksFromMarkdown,
  getTopicDetailView,
  hydrateCodeCitationsInHtml,
} from "@/modules/community-read";
import { searchTopicsInPg } from "@/modules/search/pg-fallback";
import { auditLegacyCodeCites } from "../../scripts/audit-legacy-code-cites";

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

describe("R5.2 02 PG 集成测试：代码引用可见性、修订失效、摘要搜索防泄漏与只读盘点", () => {
  const repoRoot = process.cwd();
  const tag = `r52c_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;
  let defaultCategoryId = "";

  const createdUserIds: string[] = [];
  const createdTopicIds: string[] = [];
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
  });

  afterAll(async () => {
    try {
      if (createdUserIds.length > 0) {
        await migrationPool
          .query(`DELETE FROM "blocks" WHERE "user_id" = ANY($1::bigint[]) OR "blocked_id" = ANY($1::bigint[])`, [
            createdUserIds,
          ])
          .catch(() => {});
      }
      if (createdTopicIds.length > 0) {
        await migrationPool
          .query(`UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`, [
            createdTopicIds,
          ])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "revisions" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds])
          .catch(() => {});
        await migrationPool
          .query(`DELETE FROM "risk_signals" WHERE "kind" = 'topic' AND "resource_id" = ANY($1::bigint[])`, [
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
            [...createdUserIds, ...createdTopicIds, ...createdCommentIds],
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

  async function createVerifiedUser(suffix: string) {
    const username = `${tag}_${suffix}`.slice(0, 24);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "created_at", "received_likes", "sandbox_until")
       VALUES ($1, $2, $3, $4, 'user', 'active', now() - interval '30 days', 5, now() - interval '30 days')
       RETURNING "id"::text`,
      [username, `${username}@example.test`, `${username}@example.test`, `R52 ${suffix}`],
    );
    const id = res.rows[0]!.id;
    createdUserIds.push(id);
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
    return { id, role: "user" as const, status: "active" as const };
  }

  it("完整闭环：引用不拷明文 -> 隐藏不可见 -> 恢复重现 -> 编辑失效不回填 -> 删除不可见 -> 摘要搜索不泄漏 -> 只读盘点", async () => {
    const authorA = await createVerifiedUser("a");
    const authorB = await createVerifiedUser("b");
    const viewerC = await createVerifiedUser("c");

    const topicRes = await createTopic({
      actor: authorA,
      input: {
        title: `R52 代码引用可见性验证 ${tag}`,
        body: "这是用于验证 R5.2 结构化代码引用可见性的测试主题正文。",
        categoryId: defaultCategoryId,
        tagIds: [],
        aiAssisted: false,
      },
    });
    const topicId = topicRes.id;
    createdTopicIds.push(topicId);
    expect(topicRes.status).toBe("published");

    const secretNonce = crypto.randomBytes(6).toString("hex");
    const floor1Secret2 = `ZEBRA_CONFIDENTIAL_CODE_BETA_${secretNonce}`;
    const floor1Secret3 = `QUARTZ_CONFIDENTIAL_CODE_GAMMA_${secretNonce}`;
    const floor1Md = [
      "原楼示例代码：",
      "",
      "```ts",
      "const headerLine = 1;",
      `const secretTwo = "${floor1Secret2}";`,
      `const secretThree = "${floor1Secret3}";`,
      "const footerLine = 4;",
      "```",
    ].join("\n");

    const floor1 = await createComment({
      actor: authorA,
      topicId,
      input: {
        body: floor1Md,
        aiAssisted: false,
      },
      initialStatus: "published",
    });
    createdCommentIds.push(floor1.id);

    const blocks = extractCodeBlocksFromMarkdown(floor1Md);
    expect(blocks.length).toBe(1);
    const citedSnippet = blocks[0]!.lines.slice(1, 3).join("\n");
    const citeDirective = buildCodeCiteDirective({
      topicId,
      kind: "c",
      contentId: floor1.id,
      revision: floor1.version,
      blockIndex: 1,
      startLine: 2,
      endLine: 3,
      floor: floor1.floor,
      digest: computeCodeCiteDigest(citedSnippet),
    });

    const userBOwnText = `USER_B_OWN_NOTE_${tag}`;
    const floor2Md = `${citeDirective}\n\n${userBOwnText}`;
    const floor2 = await createComment({
      actor: authorB,
      topicId,
      input: {
        body: floor2Md,
        aiAssisted: false,
      },
      initialStatus: "published",
    });
    createdCommentIds.push(floor2.id);

    // 1. 核验 DB 中 floor2 的 body_md / body_html 均不含原楼明文
    const f2Db = await migrationPool.query<{ body_md: string; body_html: string }>(
      `SELECT "body_md", "body_html" FROM "comments" WHERE "id" = $1`,
      [floor2.id],
    );
    expect(f2Db.rows[0]!.body_md).not.toContain(floor1Secret2);
    expect(f2Db.rows[0]!.body_md).not.toContain(floor1Secret3);
    expect(f2Db.rows[0]!.body_html).not.toContain(floor1Secret2);
    expect(f2Db.rows[0]!.body_html).not.toContain(floor1Secret3);
    expect(f2Db.rows[0]!.body_html).toContain(`class="of-code-cite-ref"`);
    expect(f2Db.rows[0]!.body_html).toContain(`data-code-cite-state="pending"`);

    // 2. 初始可见：访客与成员均看到高亮代码并保留用户手写正文
    const findFloor2Html = async (viewerId: string | null) => {
      const view = await getTopicDetailView({
        topicId,
        page: 1,
        onlyOp: false,
        viewerId,
        viewerRole: viewerId ? "user" : "guest",
      });
      expect(view.kind).toBe("ok");
      if (view.kind !== "ok") throw new Error("unexpected view kind");
      const entry = view.data.floors.find((f) => f.available && f.id === floor2.id);
      expect(entry && entry.available).toBe(true);
      return {
        html: entry && entry.available ? entry.bodyHtml : "",
        summaries: view.data.summaries,
      };
    };

    const guestInitial = await findFloor2Html(null);
    expect(guestInitial.html).toContain(`data-code-cite-state="resolved"`);
    expect(guestInitial.html).toContain(floor1Secret2);
    expect(guestInitial.html).toContain(floor1Secret3);
    expect(guestInitial.html).toContain(userBOwnText);

    const memberInitial = await findFloor2Html(authorB.id);
    expect(memberInitial.html).toContain(`data-code-cite-state="resolved"`);
    expect(memberInitial.html).toContain(floor1Secret2);
    expect(memberInitial.html).toContain(userBOwnText);

    // 3. 屏蔽关系：viewerC 屏蔽 authorA 后不可见引用代码，仍保留 floor2 手写正文
    await migrationPool.query(
      `INSERT INTO "blocks" ("user_id", "blocked_id") VALUES ($1, $2)`,
      [viewerC.id, authorA.id],
    );
    const blockedView = await findFloor2Html(viewerC.id);
    expect(blockedView.html).toContain(`data-code-cite-state="unavailable"`);
    expect(blockedView.html).not.toContain(floor1Secret2);
    expect(blockedView.html).toContain(userBOwnText);

    // 4. 跨帖直接调用 hydrateCodeCitationsInHtml（无跨帖权限）不泄漏
    const crossHtml = await hydrateCodeCitationsInHtml(f2Db.rows[0]!.body_html, {
      topicId: "999999999",
      viewerId: authorB.id,
      viewerRole: "user",
    });
    expect(crossHtml).toContain(`data-code-cite-state="unavailable"`);
    expect(crossHtml).not.toContain(floor1Secret2);

    // 5. 隐藏原楼：访客与成员查 floor2 均不可见，保留手写正文
    await moderateCommentVisibility({
      commentId: floor1.id,
      action: "hide",
      reason: "r52 test hide",
    });
    const guestHidden = await findFloor2Html(null);
    expect(guestHidden.html).toContain(`data-code-cite-state="unavailable"`);
    expect(guestHidden.html).not.toContain(floor1Secret2);
    expect(guestHidden.html).not.toContain(floor1Secret3);
    expect(guestHidden.html).toContain(userBOwnText);

    const memberHidden = await findFloor2Html(authorB.id);
    expect(memberHidden.html).toContain(`data-code-cite-state="unavailable"`);
    expect(memberHidden.html).not.toContain(floor1Secret2);
    expect(memberHidden.html).toContain(userBOwnText);

    // 6. 推荐摘要与搜索不泄漏原楼代码或引用指令
    await migrationPool.query(
      `UPDATE "topics" SET "recommended_id" = $2 WHERE "id" = $1`,
      [topicId, floor2.id],
    );
    const hiddenWithSummary = await findFloor2Html(null);
    const recSummary = hiddenWithSummary.summaries.find((s) => s.commentId === floor2.id);
    expect(recSummary).toBeDefined();
    expect(recSummary!.excerpt).toContain(userBOwnText.replaceAll("_", " "));
    expect(recSummary!.excerpt).not.toContain(floor1Secret2);
    expect(recSummary!.excerpt).not.toContain("?cite=");

    const searchRes = await searchTopicsInPg({
      pool: appPool,
      query: floor1Secret2,
      page: 1,
    });
    expect(searchRes.items.some((i) => i.id === topicId)).toBe(false);

    // 7. 恢复原楼（未改修订与代码）：自动重新展示高亮代码
    await migrationPool.query(
      `UPDATE "comments" SET "status" = 'published' WHERE "id" = $1`,
      [floor1.id],
    );
    const guestRestored = await findFloor2Html(null);
    expect(guestRestored.html).toContain(`data-code-cite-state="resolved"`);
    expect(guestRestored.html).toContain(floor1Secret2);
    expect(guestRestored.html).toContain(floor1Secret3);
    expect(guestRestored.html).toContain(userBOwnText);

    // 8. 编辑原楼改变代码行内容（version 递增）：失效占位且严禁回填新版同号行
    const newSecret2 = `EDITED_NEW_V2_LINE_2_${tag}`;
    const newSecret3 = `EDITED_NEW_V2_LINE_3_${tag}`;
    const editedMd = floor1Md
      .replace(floor1Secret2, newSecret2)
      .replace(floor1Secret3, newSecret3);
    const curFloor1Ver = await migrationPool.query<{ version: string }>(
      `SELECT "version"::text FROM "comments" WHERE "id" = $1`,
      [floor1.id],
    );
    await updateComment({
      actor: authorA,
      commentId: floor1.id,
      body: editedMd,
      ifMatchHeader: `"${curFloor1Ver.rows[0]!.version}"`,
    });
    const staleView = await findFloor2Html(null);
    expect(staleView.html).toContain(`data-code-cite-state="stale"`);
    expect(staleView.html).not.toContain(floor1Secret2);
    expect(staleView.html).not.toContain(newSecret2);
    expect(staleView.html).not.toContain(newSecret3);
    expect(staleView.html).toContain(userBOwnText);

    // 9. 删除原楼：不可见占位，保留手写正文
    await migrationPool.query(
      `UPDATE "comments" SET "status" = 'deleted' WHERE "id" = $1`,
      [floor1.id],
    );
    const deletedView = await findFloor2Html(null);
    expect(deletedView.html).toContain(`data-code-cite-state="unavailable"`);
    expect(deletedView.html).not.toContain(floor1Secret2);
    expect(deletedView.html).not.toContain(newSecret2);
    expect(deletedView.html).toContain(userBOwnText);

    // 10. 历史存量只读盘点脚本验证（严禁写库、严禁输出敏感明文）
    const legacySecret = `LEGACY_PASTE_SECRET_${tag}`;
    const mixedSecret = `MIXED_MANUAL_SECRET_${tag}`;
    const legacyMd = [
      `> [引用#1 楼代码 r1 · 块 1 · L2-L3](/t/${topicId}?cite=c-${floor1.id}-r1-b1-L2-L3#code-c-${floor1.id}-r1-b1-L2-L3)`,
      `> \`${legacySecret}\``,
      "",
      "旧版回复",
    ].join("\n");
    const mixedMd = [
      `参考 [旧代码](/t/${topicId}?cite=c-${floor1.id}-r1-b1-L2-L3#code-c-${floor1.id}-r1-b1-L2-L3)`,
      "```ts",
      `const x = "${mixedSecret}";`,
      "```",
    ].join("\n");

    const [legacyHtml, mixedHtml] = await Promise.all([
      renderMarkdown(legacyMd, { isPreview: true }),
      renderMarkdown(mixedMd, { isPreview: true }),
    ]);

    const insLegacy = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 901, $3, $4, 'published', now())
       RETURNING "id"::text`,
      [topicId, authorB.id, legacyMd, legacyHtml.html],
    );
    const insMixed = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, 902, $3, $4, 'published', now())
       RETURNING "id"::text`,
      [topicId, authorB.id, mixedMd, mixedHtml.html],
    );
    createdCommentIds.push(insLegacy.rows[0]!.id, insMixed.rows[0]!.id);

    const report = await auditLegacyCodeCites({
      databaseUrl: process.env.DATABASE_URL!,
    });
    expect(report.readOnly).toBe(true);
    expect(report.summary.structuredDirectiveRecords).toBeGreaterThanOrEqual(1);
    expect(report.summary.highConfidenceLegacyRecords).toBeGreaterThanOrEqual(1);
    expect(report.summary.ambiguousManualMixedRecords).toBeGreaterThanOrEqual(1);

    const serializedReport = JSON.stringify(report);
    expect(serializedReport).not.toContain(legacySecret);
    expect(serializedReport).not.toContain(mixedSecret);
    expect(serializedReport).not.toContain(floor1Secret2);
    expect(serializedReport).not.toContain(userBOwnText);

    // 确认只读脚本未改动任何历史记录原文
    const verifyLegacy = await migrationPool.query<{ body_md: string }>(
      `SELECT "body_md" FROM "comments" WHERE "id" = $1`,
      [insLegacy.rows[0]!.id],
    );
    expect(verifyLegacy.rows[0]!.body_md).toBe(legacyMd);
  });
});
