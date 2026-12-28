import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getAuthContext } from "@/app/api/auth/context/route";
import { closeAllPools } from "@/db/client";
import type { AuthActor } from "@/modules/identity/authorize";
import { executeModerationAction } from "@/modules/moderation";
import { reportOutboundLink, resolveOutboundRefForPage } from "@/modules/outbound";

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

describe("RC.2.1 回归集成测试：审核放行外链回填、first_topic 任务进度与 CSRF 复用", () => {
  const tag = `rc2fix_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  const userIds: string[] = [];
  const categoryIds: string[] = [];
  const topicIds: string[] = [];
  const commentIds: string[] = [];

  let ownerActor!: AuthActor;
  let memberId = "";
  let categoryId = "";

  beforeAll(async () => {
    loadDotEnvIfPresent();
    migrationPool = new Pool({
      connectionString: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
      max: 4,
    });

    const catRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, 'RC.2.1 测试分类', 'MessageSquareText', '#2563eb', 990, false, 'active')
       RETURNING "id"::text`,
      [`cat-${tag}`, `RC2.1 ${tag}`],
    );
    categoryId = catRes.rows[0]!.id;
    categoryIds.push(categoryId);

    const ownerRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch", "verified_at", "sandbox_until")
       VALUES ($1, $2, $2, $3, 'owner', 'active', 0, now(), now() - interval '1 day')
       RETURNING "id"::text`,
      [`own_${tag}`, `own_${tag}@example.invalid`, `Owner ${tag}`],
    );
    const ownerId = ownerRes.rows[0]!.id;
    userIds.push(ownerId);
    await migrationPool.query(
      `INSERT INTO "mfa_factors" ("user_id", "sealed_secret", "last_step", "enabled_at")
       VALUES ($1, 'test:sealed', 0, now())`,
      [ownerId],
    );
    ownerActor = {
      id: ownerId,
      role: "owner",
      status: "active",
      mfaEnabled: true,
      recentlyElevated: true,
    };

    const memberRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "auth_epoch", "verified_at", "sandbox_until")
       VALUES ($1, $2, $2, $3, 'user', 'active', 0, now(), now() + interval '7 day')
       RETURNING "id"::text`,
      [`mem_${tag}`, `mem_${tag}@example.invalid`, `Member ${tag}`],
    );
    memberId = memberRes.rows[0]!.id;
    userIds.push(memberId);

    await migrationPool.query(
      `INSERT INTO "growth_accounts" ("user_id", "xp", "level") VALUES ($1, 0, 1) ON CONFLICT DO NOTHING`,
      [memberId],
    );
  });

  afterAll(async () => {
    try {
      if (topicIds.length > 0 || commentIds.length > 0) {
        const linkIdRes = await migrationPool.query<{ id: string }>(
          `SELECT "id"::text FROM "outbound_links"
           WHERE ("source_type" = 'topic' AND "source_id" = ANY($1::bigint[]))
              OR ("source_type" = 'comment' AND "source_id" = ANY($2::bigint[]))`,
          [topicIds, commentIds],
        );
        const linkIds = linkIdRes.rows.map((r) => r.id);
        if (linkIds.length > 0) {
          const caseRes = await migrationPool.query<{ id: string }>(
            `SELECT "id"::text FROM "cases" WHERE "kind" = 'outbound' AND "resource_id" = ANY($1::bigint[])`,
            [linkIds],
          );
          const caseIds = caseRes.rows.map((r) => r.id);
          if (caseIds.length > 0) {
            await migrationPool.query(`DELETE FROM "reports" WHERE "case_id" = ANY($1::bigint[])`, [caseIds]);
            await migrationPool.query(`DELETE FROM "outbox" WHERE "payload"->>'caseId' = ANY($1::text[])`, [caseIds]);
            await migrationPool.query(`DELETE FROM "cases" WHERE "id" = ANY($1::bigint[])`, [caseIds]);
          }
          await migrationPool.query(`DELETE FROM "outbox" WHERE "payload"->>'linkId' = ANY($1::text[])`, [linkIds]);
        }
        await migrationPool.query(
          `DELETE FROM "outbound_links"
           WHERE ("source_type" = 'topic' AND "source_id" = ANY($1::bigint[]))
              OR ("source_type" = 'comment' AND "source_id" = ANY($2::bigint[]))`,
          [topicIds, commentIds],
        );
        await migrationPool.query(
          `DELETE FROM "outbox"
           WHERE ("aggregate_id" = ANY($1::bigint[]))
              OR ("aggregate_id" = ANY($2::bigint[]))
              OR ("aggregate_id" = ANY($3::bigint[]))`,
          [topicIds, commentIds, userIds],
        );
      }
      if (userIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "progress_events"
           WHERE "instance_id" IN (SELECT "id" FROM "task_instances" WHERE "user_id" = ANY($1::bigint[]))`,
          [userIds],
        );
        await migrationPool.query(`DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
        await migrationPool.query(`DELETE FROM "growth_accounts" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
        await migrationPool.query(`DELETE FROM "audit" WHERE "actor_id" = ANY($1::bigint[])`, [userIds]);
      }
      if (commentIds.length > 0) {
        await migrationPool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [commentIds]);
      }
      if (topicIds.length > 0) {
        await migrationPool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [topicIds]);
      }
      if (categoryIds.length > 0) {
        await migrationPool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [categoryIds]);
      }
      if (userIds.length > 0) {
        await migrationPool.query(`DELETE FROM "mfa_factors" WHERE "user_id" = ANY($1::bigint[])`, [userIds]);
        await migrationPool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [userIds]);
      }
    } finally {
      await migrationPool.end();
      await closeAllPools();
    }
  });

  it("RC2-F001 & RC2-F008: 待审主题与评论 approve 放行后回填 /jump/{ref} 并推进 first_topic 任务", async () => {
    const topicRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "toc", "kind", "status", "published_at")
       VALUES ($1, $2, $3, $4, '<p><a data-outbound-token="0">示例外链</a></p>', '[]'::jsonb, 'discussion', 'pending_review', NULL)
       RETURNING "id"::text`,
      [categoryId, memberId, `RC2.1 沙盒待审主题 ${tag}`, "请参考 [示例文档](https://example.com/rc2-1-guide)"],
    );
    const topicId = topicRes.rows[0]!.id;
    topicIds.push(topicId);

    const approveTopic = await executeModerationAction({
      actor: ownerActor,
      targetType: "topic",
      ids: [topicId],
      versions: { [topicId]: 1 },
      action: "approve",
      reason: "RC2.1 审核放行验证",
      requestId: `req-t-${tag}`,
    });
    expect(approveTopic.items[0]?.ok).toBe(true);
    expect(approveTopic.items[0]?.status).toBe("succeeded");

    const topicAfter = await migrationPool.query<{ body_html: string; status: string }>(
      `SELECT "body_html", "status" FROM "topics" WHERE "id" = $1`,
      [topicId],
    );
    expect(topicAfter.rows[0]!.status).toBe("published");
    expect(topicAfter.rows[0]!.body_html).toContain('href="/jump/');
    expect(topicAfter.rows[0]!.body_html).not.toContain("data-outbound-token");

    const topicLinks = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "outbound_links"
       WHERE "source_type" = 'topic' AND "source_id" = $1 AND "state" = 'active'`,
      [topicId],
    );
    expect(Number(topicLinks.rows[0]!.cnt)).toBe(1);

    const taskCheck = await migrationPool.query<{ progress: string; state: string }>(
      `SELECT "progress"::text, "state"
       FROM "task_instances"
       WHERE "user_id" = $1 AND "task_key" = 'first_topic'`,
      [memberId],
    );
    expect(taskCheck.rows.length).toBeGreaterThanOrEqual(1);
    expect(Number(taskCheck.rows[0]!.progress)).toBe(1);
    expect(["claimable", "claimed"]).toContain(taskCheck.rows[0]!.state);

    // 验证待审评论审核放行同样回填 /jump/{ref}
    const commentRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "published_at")
       VALUES ($1, $2, NULL, $3, '<p><a data-outbound-token="0">回复外链</a></p>', 'pending_review', NULL)
       RETURNING "id"::text`,
      [topicId, memberId, "补充链接：[参考资料](https://example.org/rc2-1-reply)"],
    );
    const commentId = commentRes.rows[0]!.id;
    commentIds.push(commentId);

    const approveComment = await executeModerationAction({
      actor: ownerActor,
      targetType: "comment",
      ids: [commentId],
      versions: { [commentId]: 1 },
      action: "approve",
      reason: "RC2.1 评论放行验证",
      requestId: `req-c-${tag}`,
    });
    expect(approveComment.items[0]?.ok).toBe(true);
    expect(approveComment.items[0]?.status).toBe("succeeded");

    const cmAfter = await migrationPool.query<{ body_html: string }>(
      `SELECT "body_html" FROM "comments" WHERE "id" = $1`,
      [commentId],
    );
    expect(cmAfter.rows[0]!.body_html).toContain('href="/jump/');
    expect(cmAfter.rows[0]!.body_html).not.toContain("data-outbound-token");

    const cmLinks = await migrationPool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "outbound_links"
       WHERE "source_type" = 'comment' AND "source_id" = $1 AND "state" = 'active'`,
      [commentId],
    );
    expect(Number(cmLinks.rows[0]!.cnt)).toBe(1);

    // RC2-F009：模拟仅改标题导致 topics.version 递增，正文仍包含 /jump/{ref} 时外链必须保持有效且可举报
    const topicRefRes = await migrationPool.query<{ ref: string }>(
      `SELECT "ref" FROM "outbound_links"
       WHERE "source_type" = 'topic' AND "source_id" = $1 AND "state" = 'active'
       LIMIT 1`,
      [topicId],
    );
    const topicRef = topicRefRes.rows[0]!.ref;
    await migrationPool.query(
      `UPDATE "topics" SET "title" = "title" || ' (改标题)', "version" = "version" + 1 WHERE "id" = $1`,
      [topicId],
    );
    const afterTitleBump = await resolveOutboundRefForPage({
      ref: topicRef,
      origin: "http://127.0.0.1:3000",
      recordStat: false,
    });
    expect(afterTitleBump.status).toBe("ready");

    const rpt = await reportOutboundLink({
      ref: topicRef,
      reporterId: ownerActor.id!,
      reason: "spam",
      detail: "RC2-F009 改标题后举报验证",
      origin: "http://127.0.0.1:3000",
    });
    expect(rpt.caseId).toBeTruthy();

    // 若正文真实改版移除了该 /jump/{ref}，旧引用应立即失效且不泄漏目标域名
    await migrationPool.query(
      `UPDATE "topics" SET "body_html" = '<p>已移除外链</p>', "version" = "version" + 1 WHERE "id" = $1`,
      [topicId],
    );
    const afterBodyRemoval = await resolveOutboundRefForPage({
      ref: topicRef,
      origin: "http://127.0.0.1:3000",
      recordStat: false,
    });
    expect(afterBodyRemoval.status).toBe("unavailable");
    expect(afterBodyRemoval.classification?.hostAscii).toBeUndefined();
  });

  it("RC2-F005: GET /api/auth/context 已有合法 CSRF Cookie 时复用而不轮换 Set-Cookie", async () => {
    const req1 = new Request("http://127.0.0.1:3000/api/auth/context", { method: "GET" });
    const res1 = await getAuthContext(req1, { params: Promise.resolve({}) });
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as { ok: boolean; data: { csrf: string } };
    expect(json1.ok).toBe(true);
    const csrf1 = json1.data.csrf;
    expect(csrf1.length).toBeGreaterThan(20);

    const setCookies1 = res1.headers.getSetCookie();
    expect(setCookies1.some((c) => c.includes("csrf="))).toBe(true);
    const cookieHeader = setCookies1.map((c) => c.split(";")[0]!).join("; ");

    const req2 = new Request("http://127.0.0.1:3000/api/auth/context", {
      method: "GET",
      headers: { cookie: cookieHeader },
    });
    const res2 = await getAuthContext(req2, { params: Promise.resolve({}) });
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as { ok: boolean; data: { csrf: string } };
    expect(json2.ok).toBe(true);
    expect(json2.data.csrf).toBe(csrf1);

    const setCookies2 = res2.headers.getSetCookie();
    expect(setCookies2.some((c) => c.includes("csrf="))).toBe(false);
  });
});
