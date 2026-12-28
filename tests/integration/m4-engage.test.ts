import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools, getAppPool } from "@/db/client";
import { isAppError } from "@/lib/http/errors";
import {
  getTopicDetailView,
  listTopicsForBoard,
} from "@/modules/community-read";
import {
  applyAcceptedReputation,
  listBookmarks,
  setBookmark,
  setReaction,
  tipWithPoint,
} from "@/modules/wallet";
import {
  enqueueNotification,
  listNotifications,
  markNotificationsRead,
  setBlock,
} from "@/modules/notifications";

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

describe("M4 engage PostgreSQL 集成测试 (Q023, Q029–Q031)", () => {
  const tag = `m4eng_${crypto.randomBytes(4).toString("hex")}`;
  let migrationPool: Pool;
  let appPool: Pool;

  const userIds: string[] = [];
  const categoryIds: string[] = [];
  const topicIds: string[] = [];
  const commentIds: string[] = [];
  const walletIds: string[] = [];
  const transferIds: string[] = [];
  const notifIds: string[] = [];
  const outboxKeys: string[] = [];

  let authorId = "";
  let voterId = "";
  let tipperId = "";
  let sandboxUserId = "";
  let recipientAId = "";
  let recipientBId = "";
  let catId = "";
  let catSlug = "";
  let qaCatId = "";
  let mainTopicId = "";

  async function seedUser(label: string, opts?: { sandboxFuture?: boolean }): Promise<string> {
    const email = `${tag}_${label}@example.test`;
    const username = `${tag}_${label}`.slice(0, 24);
    const sandboxUntil = opts?.sandboxFuture
      ? new Date(Date.now() + 24 * 60 * 60_000)
      : new Date(Date.now() - 24 * 60 * 60_000);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "users" (
         "username", "email", "email_key", "display_name", "role", "status",
         "sandbox_until", "reputation", "received_likes"
       )
       VALUES ($1, $2, $3, $4, 'user', 'active', $5, 80, 0)
       RETURNING "id"::text`,
      [username, email, email.toLowerCase(), `测试_${label}`, sandboxUntil],
    );
    const id = res.rows[0]!.id;
    userIds.push(id);
    return id;
  }

  async function seedWallet(userId: string, balance: number): Promise<string> {
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
       VALUES ($1, $2, 0, 'user')
       RETURNING "id"::text`,
      [userId, balance],
    );
    const id = res.rows[0]!.id;
    walletIds.push(id);
    return id;
  }

  async function seedTopic(opts: {
    categoryId: string;
    authorId: string;
    title: string;
    body?: string;
    kind?: "discussion" | "qa";
    pinScope?: "global" | "category" | null;
    featured?: boolean;
    likes?: number;
    awards?: number;
    bumpOffsetMin?: number;
    status?: string;
  }): Promise<string> {
    const bump = new Date(Date.now() - (opts.bumpOffsetMin ?? 0) * 60_000);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "topics" (
         "category_id", "author_id", "title", "body_md", "body_html", "kind", "status",
         "pin_scope", "featured", "likes", "awards", "last_bump_at", "published_at"
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)
       RETURNING "id"::text`,
      [
        opts.categoryId,
        opts.authorId,
        opts.title,
        opts.body ?? "这是一段用于集成测试的主题正文内容。",
        `<p>${opts.body ?? "这是一段用于集成测试的主题正文内容。"}</p>`,
        opts.kind ?? "discussion",
        opts.status ?? "published",
        opts.pinScope ?? null,
        opts.featured ?? false,
        opts.likes ?? 0,
        opts.awards ?? 0,
        bump,
      ],
    );
    const id = res.rows[0]!.id;
    topicIds.push(id);
    return id;
  }

  async function seedComment(opts: {
    topicId: string;
    authorId: string;
    floor: number;
    body: string;
    status?: string;
    likes?: number;
    dislikes?: number;
    awards?: number;
    hotScore?: number;
    collapsed?: boolean;
    demoted?: boolean;
  }): Promise<string> {
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO "comments" (
         "topic_id", "author_id", "floor", "body_md", "body_html", "status",
         "likes", "dislikes", "awards", "hot_score", "collapsed", "demoted", "published_at"
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
       RETURNING "id"::text`,
      [
        opts.topicId,
        opts.authorId,
        opts.floor,
        opts.body,
        `<p>${opts.body}</p>`,
        opts.status ?? "published",
        opts.likes ?? 0,
        opts.dislikes ?? 0,
        opts.awards ?? 0,
        opts.hotScore ?? 0,
        opts.collapsed ?? false,
        opts.demoted ?? false,
      ],
    );
    const id = res.rows[0]!.id;
    commentIds.push(id);
    return id;
  }

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    if (!process.env.DATABASE_URL || !process.env.MIGRATION_DATABASE_URL) {
      throw new Error("缺少 DATABASE_URL / MIGRATION_DATABASE_URL");
    }
    migrationPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    appPool = getAppPool();

    catSlug = `${tag}-gen`.toLowerCase();
    const qaSlug = `${tag}-qa`.toLowerCase();

    const c1 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '测试分类', 'MessageSquareText', '#6088ac', 10, false, 'active')
       RETURNING "id"::text`,
      [catSlug, `测试区_${tag}`],
    );
    catId = c1.rows[0]!.id;
    categoryIds.push(catId);

    const c2 = await migrationPool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '问答测试区', 'CircleHelp', '#c27c36', 11, true, 'active')
       RETURNING "id"::text`,
      [qaSlug, `问答区_${tag}`],
    );
    qaCatId = c2.rows[0]!.id;
    categoryIds.push(qaCatId);

    authorId = await seedUser("au");
    voterId = await seedUser("vt");
    tipperId = await seedUser("tp");
    sandboxUserId = await seedUser("sb", { sandboxFuture: true });
    recipientAId = await seedUser("ra");
    recipientBId = await seedUser("rb");

    await seedWallet(authorId, 0);
    await seedWallet(voterId, 10);
    await seedWallet(tipperId, 1);
    await seedWallet(sandboxUserId, 5);
    await seedWallet(recipientAId, 0);
    await seedWallet(recipientBId, 0);

    // 种 36 篇主题（其中 2 篇置顶，用于验证 35/1 分页与置顶计入 35）
    for (let i = 1; i <= 36; i++) {
      const tid = await seedTopic({
        categoryId: catId,
        authorId,
        title: `${tag} 列表主题 #${i}`,
        pinScope: i === 1 ? "global" : i === 2 ? "category" : null,
        featured: i === 5,
        likes: i === 10 ? 20 : i === 11 ? 5 : 0,
        awards: i === 10 ? 3 : 0,
        bumpOffsetMin: i,
      });
      if (i === 10) mainTopicId = tid;
    }
  });

  afterAll(async () => {
    try {
      // 收集所有涉及的 wallet_id 与 transfer_id，保证精确零残留清理
      if (userIds.length > 0) {
        const wRes = await migrationPool.query<{ id: string }>(
          `SELECT "id"::text FROM "wallets" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
        for (const r of wRes.rows) {
          if (!walletIds.includes(r.id)) walletIds.push(r.id);
        }
      }
      if (walletIds.length > 0) {
        const trRes = await migrationPool.query<{ id: string }>(
          `SELECT "id"::text FROM "transfers"
           WHERE "from_id" = ANY($1::bigint[]) OR "to_id" = ANY($1::bigint[])`,
          [walletIds],
        );
        for (const r of trRes.rows) {
          if (!transferIds.includes(r.id)) transferIds.push(r.id);
        }
      }

      if (notifIds.length > 0 || userIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "notifications" WHERE "recipient_id" = ANY($1::bigint[])`,
          [userIds],
        );
      }
      if (userIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "idempotency" WHERE "scope" = ANY($1::text[])`,
          [
            userIds.flatMap((uid) => [
              `u:${uid}:POST:/api/awards`,
              `u:${uid}:POST:/api/notifications/read`,
            ]),
          ],
        );
        await migrationPool.query(
          `DELETE FROM "outbox" WHERE "event_key" LIKE 'award.tipped:%' AND ("payload"->>'fromUserId') = ANY($1::text[])`,
          [userIds],
        );
        if (outboxKeys.length > 0) {
          await migrationPool.query(
            `DELETE FROM "outbox" WHERE "event_key" = ANY($1::text[])`,
            [outboxKeys],
          );
        }
        await migrationPool.query(
          `DELETE FROM "votes" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "bookmarks" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "follows" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "blocks" WHERE "user_id" = ANY($1::bigint[]) OR "blocked_id" = ANY($1::bigint[])`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "reputation_events" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
      }
      if (topicIds.length > 0) {
        await migrationPool.query(
          `UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`,
          [topicIds],
        );
      }
      if (commentIds.length > 0 || topicIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "comments" WHERE "topic_id" = ANY($1::bigint[])`,
          [topicIds],
        );
      }
      if (topicIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`,
          [topicIds],
        );
      }
      if (transferIds.length > 0) {
        // 测试清理暂时关闭延迟双分录触发器（仅迁移角色）
        const c = await migrationPool.connect();
        try {
          await c.query("BEGIN");
          await c.query(`ALTER TABLE "entries" DISABLE TRIGGER "trg_entries_double_entry"`);
          await c.query(`DELETE FROM "entries" WHERE "transfer_id" = ANY($1::bigint[])`, [transferIds]);
          await c.query(`DELETE FROM "transfers" WHERE "id" = ANY($1::bigint[])`, [transferIds]);
          await c.query(`ALTER TABLE "entries" ENABLE TRIGGER "trg_entries_double_entry"`);
          await c.query("COMMIT");
        } catch (err) {
          await c.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          c.release();
        }
      }
      if (walletIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "wallets" WHERE "id" = ANY($1::bigint[])`,
          [walletIds],
        );
      }
      if (categoryIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`,
          [categoryIds],
        );
      }
      if (userIds.length > 0) {
        await migrationPool.query(
          `DELETE FROM "progress_events"
           WHERE "instance_id" IN (SELECT "id" FROM "task_instances" WHERE "user_id" = ANY($1::bigint[]))`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "task_instances" WHERE "user_id" = ANY($1::bigint[])`,
          [userIds],
        );
        await migrationPool.query(
          `DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`,
          [userIds],
        );
      }
    } finally {
      await migrationPool.end().catch(() => {});
      await closeAllPools();
    }
  });

  it("Q023：36 帖分页 35/1，置顶合并去重计入 35，超末页返回 out_of_range", async () => {
    const p1 = await listTopicsForBoard({
      sort: "active",
      page: 1,
      categorySlug: catSlug,
    });
    expect(p1.kind).toBe("ok");
    expect(p1.total).toBe(36);
    expect(p1.totalPages).toBe(2);
    expect(p1.items).toHaveLength(35);
    expect(p1.items[0]!.pinned).toBe(true);
    expect(p1.items[1]!.pinned).toBe(true);

    const p2 = await listTopicsForBoard({
      sort: "active",
      page: 2,
      categorySlug: catSlug,
    });
    expect(p2.kind).toBe("ok");
    expect(p2.items).toHaveLength(1);

    const p1Ids = new Set(p1.items.map((x) => x.id));
    expect(p1Ids.has(p2.items[0]!.id)).toBe(false);

    const p3 = await listTopicsForBoard({
      sort: "active",
      page: 3,
      categorySlug: catSlug,
    });
    expect(p3.kind).toBe("out_of_range");
    expect(p3.totalPages).toBe(2);

    const featured = await listTopicsForBoard({
      sort: "featured",
      page: 1,
      categorySlug: catSlug,
    });
    expect(featured.items).toHaveLength(1);
    expect(featured.items[0]!.featured).toBe(true);

    const hot = await listTopicsForBoard({
      sort: "hot",
      page: 1,
      categorySlug: catSlug,
    });
    expect(hot.items[0]!.id).toBe(mainTopicId);
  });

  it("Q029：采纳 #31 前置摘要、热评 >=5 排除折叠/采纳、only_op 保持原楼号区间", async () => {
    const qaTopicId = await seedTopic({
      categoryId: qaCatId,
      authorId,
      title: `${tag} 问答详情分页测试`,
      kind: "qa",
    });

    // 种 33 层楼：#1 热评(8分)、#2 折叠高分(应排除)、#3 低分(4分，应排除)、#4 口令活动高分(应排除)、#31 已采纳、#32 楼主发言、#5 已撤回
    await seedComment({
      topicId: qaTopicId,
      authorId: voterId,
      floor: 1,
      body: "高分热评楼层",
      hotScore: 8,
    });
    await seedComment({
      topicId: qaTopicId,
      authorId: voterId,
      floor: 2,
      body: "被折叠高分楼层",
      hotScore: 12,
      collapsed: true,
    });
    await seedComment({
      topicId: qaTopicId,
      authorId: voterId,
      floor: 3,
      body: "未达阈值楼层",
      hotScore: 4,
    });
    const phraseCommentId = await seedComment({
      topicId: qaTopicId,
      authorId: voterId,
      floor: 4,
      body: "参加活动口令",
      hotScore: 20,
    });
    await migrationPool.query(
      `UPDATE "comments" SET "activity_phrase" = true WHERE "id" = $1`,
      [phraseCommentId],
    );
    await seedComment({
      topicId: qaTopicId,
      authorId: voterId,
      floor: 5,
      body: "敏感已撤回正文",
      status: "withdrawn",
    });
    const acceptedCommentId = await seedComment({
      topicId: qaTopicId,
      authorId: recipientAId,
      floor: 31,
      body: "这是第 31 楼被采纳的标准答案",
      hotScore: 10,
    });
    await seedComment({
      topicId: qaTopicId,
      authorId,
      floor: 32,
      body: "楼主在第 2 页补充说明",
    });

    await migrationPool.query(
      `UPDATE "topics"
       SET "last_floor" = 32, "reply_count" = 5, "accepted_id" = $2
       WHERE "id" = $1`,
      [qaTopicId, acceptedCommentId],
    );

    const p1 = await getTopicDetailView({
      topicId: qaTopicId,
      page: 1,
      onlyOp: false,
      viewerId: voterId,
    });
    expect(p1.kind).toBe("ok");
    if (p1.kind !== "ok") return;

    // 摘要顺序：已采纳(#31) -> 热评(#1)；排除折叠(#2)、低分(#3)、且已采纳不重复进热评
    expect(p1.data.summaries.map((s) => `${s.kind}:${s.floor}`)).toEqual([
      "accepted:31",
      "hot:1",
    ]);
    expect(p1.data.summaries[0]!.targetPage).toBe(2);

    // 第 1 页楼层占位保留 #5「此回复已移除」且不含原文
    const f5 = p1.data.floors.find((f) => f.floor === 5);
    expect(f5?.available).toBe(false);
    if (f5 && !f5.available) {
      expect(f5.placeholder).toBe("此回复已移除");
    }

    // only_op=1 关闭前置摘要，保留固定区间 #1–#30 并给出 nextOpPage=2
    const p1Op = await getTopicDetailView({
      topicId: qaTopicId,
      page: 1,
      onlyOp: true,
      viewerId: voterId,
    });
    expect(p1Op.kind).toBe("ok");
    if (p1Op.kind !== "ok") return;
    expect(p1Op.data.summaries).toHaveLength(0);
    expect(p1Op.data.floors).toHaveLength(0);
    expect(p1Op.data.floorStart).toBe(1);
    expect(p1Op.data.floorEnd).toBe(30);
    expect(p1Op.data.nextOpPage).toBe(2);

    const p2Op = await getTopicDetailView({
      topicId: qaTopicId,
      page: 2,
      onlyOp: true,
      viewerId: voterId,
    });
    expect(p2Op.kind).toBe("ok");
    if (p2Op.kind !== "ok") return;
    expect(p2Op.data.floors).toHaveLength(1);
    expect(p2Op.data.floors[0]!.floor).toBe(32);

    // 验证采纳信誉联动 +5 / -5
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await applyAcceptedReputation(client, {
        topicId: qaTopicId,
        commentId: acceptedCommentId,
        authorId: recipientAId,
        accepted: true,
        revisionTag: `${tag}_r1`,
      });
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const repAfter = await migrationPool.query<{ reputation: number }>(
      `SELECT "reputation" FROM "users" WHERE "id" = $1`,
      [recipientAId],
    );
    expect(repAfter.rows[0]!.reputation).toBe(85);
  });

  it("Q030：投票互斥/信誉同步、自投/自赏拒绝、自收藏允许", async () => {
    const targetTopicId = await seedTopic({
      categoryId: catId,
      authorId: recipientAId,
      title: `${tag} 投票收藏测试帖`,
    });

    // 自投拒绝
    await expect(
      setReaction({
        actorId: recipientAId,
        targetType: "topic",
        targetId: targetTopicId,
        value: "like",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 自赏拒绝
    await expect(
      tipWithPoint({
        actorId: recipientAId,
        targetType: "topic",
        targetId: targetTopicId,
        idempotencyKey: `self_${tag}_01`,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 自收藏允许
    const selfBm = await setBookmark({
      actorId: recipientAId,
      targetType: "topic",
      targetId: targetTopicId,
      enabled: true,
    });
    expect(selfBm.ok).toBe(true);
    const bmList = await listBookmarks(recipientAId, 1, 10);
    expect(bmList.items.some((i) => i.targetId === targetTopicId)).toBe(true);

    // 他人点赞 -> 获赞 +1、信誉 +1；改踩 -> 获赞 -1、信誉 -1、反对 +1
    const rLike = await setReaction({
      actorId: voterId,
      targetType: "topic",
      targetId: targetTopicId,
      value: "like",
    });
    expect(rLike.likes).toBe(1);
    expect(rLike.dislikes).toBe(0);

    const rDislike = await setReaction({
      actorId: voterId,
      targetType: "topic",
      targetId: targetTopicId,
      value: "dislike",
    });
    expect(rDislike.likes).toBe(0);
    expect(rDislike.dislikes).toBe(1);

    const uStat = await migrationPool.query<{ received_likes: number; reputation: number }>(
      `SELECT "received_likes", "reputation" FROM "users" WHERE "id" = $1`,
      [recipientAId],
    );
    expect(uStat.rows[0]!.received_likes).toBe(0);
    expect(uStat.rows[0]!.reputation).toBe(85);
  });

  it("Q030：最后 1 点积分并发打赏两人仅一成功且借贷平衡无负数；同键重复打赏幂等", async () => {
    const tipTargetA = await seedTopic({
      categoryId: catId,
      authorId: recipientAId,
      title: `${tag} 打赏目标A`,
    });
    const tipTargetB = await seedTopic({
      categoryId: catId,
      authorId: recipientBId,
      title: `${tag} 打赏目标B`,
    });

    // 沙盒账号打赏被拒绝
    await expect(
      tipWithPoint({
        actorId: sandboxUserId,
        targetType: "topic",
        targetId: tipTargetA,
        idempotencyKey: `sb_${tag}_001`,
      }),
    ).rejects.toMatchObject({ code: "SANDBOX_RESTRICTED" });

    // 余额仅 1 点，并发向 A 与 B 打赏：恰 1 成功、1 失败(INSUFFICIENT_POINTS)
    const results = await Promise.allSettled([
      tipWithPoint({
        actorId: tipperId,
        targetType: "topic",
        targetId: tipTargetA,
        idempotencyKey: `conc_${tag}_A`,
      }),
      tipWithPoint({
        actorId: tipperId,
        targetType: "topic",
        targetId: tipTargetB,
        idempotencyKey: `conc_${tag}_B`,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(isAppError(rejected[0]!.reason)).toBe(true);
    if (isAppError(rejected[0]!.reason)) {
      expect(rejected[0]!.reason.code).toBe("INSUFFICIENT_POINTS");
    }

    // 校验余额绝无负数，且双分录借贷平衡 SUM(delta) = 0
    const tipperBal = await migrationPool.query<{ balance: string }>(
      `SELECT "balance"::text FROM "wallets" WHERE "user_id" = $1`,
      [tipperId],
    );
    expect(tipperBal.rows[0]!.balance).toBe("0");

    const sumRes = await migrationPool.query<{ sum_delta: string }>(
      `SELECT COALESCE(SUM(e."delta"), 0)::text AS sum_delta
       FROM "entries" e
       INNER JOIN "transfers" tr ON tr."id" = e."transfer_id"
       INNER JOIN "wallets" w ON w."id" = tr."from_id"
       WHERE w."user_id" = $1`,
      [tipperId],
    );
    expect(sumRes.rows[0]!.sum_delta).toBe("0");

    // 同一幂等键重复打赏 -> 幂等回放不双扣（使用有 10 点的 voterId）
    const replayKey = `idem_${tag}_001`;
    const first = await tipWithPoint({
      actorId: voterId,
      targetType: "topic",
      targetId: tipTargetA,
      idempotencyKey: replayKey,
    });
    const second = await tipWithPoint({
      actorId: voterId,
      targetType: "topic",
      targetId: tipTargetA,
      idempotencyKey: replayKey,
    });
    expect(first.id).toBe(second.id);
    expect(second.replayed).toBe(true);

    const voterBal = await migrationPool.query<{ balance: string }>(
      `SELECT "balance"::text FROM "wallets" WHERE "user_id" = $1`,
      [voterId],
    );
    expect(voterBal.rows[0]!.balance).toBe("9");

    // 同键不同参数 -> 409 IDEMPOTENCY_CONFLICT
    await expect(
      tipWithPoint({
        actorId: voterId,
        targetType: "topic",
        targetId: tipTargetB,
        idempotencyKey: replayKey,
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("Q031：同事件提及>回复去重、游标标读不误清新消息、隐藏后无摘要、屏蔽不挡治理通知", async () => {
    const tVis = await seedTopic({
      categoryId: catId,
      authorId: voterId,
      title: `${tag} 机密可见性标题`,
    });

    // 自己给自己发通知应跳过
    const selfRes = await enqueueNotification({
      recipientId: authorId,
      actorId: authorId,
      eventKey: `${tag}:self`,
      kind: "reply",
      target: { topicId: tVis },
    });
    expect(selfRes).toBeNull();

    // 同一 event_key：先 reply，再 mention -> 升级为 mention；再 subscribed -> 不降级
    const ek = `${tag}:evt:1`;
    const n1 = await enqueueNotification({
      recipientId: authorId,
      actorId: voterId,
      eventKey: ek,
      kind: "reply",
      target: { topicId: tVis, actorId: voterId, actorName: "评论者" },
    });
    const n2 = await enqueueNotification({
      recipientId: authorId,
      actorId: voterId,
      eventKey: ek,
      kind: "mention",
      target: { topicId: tVis, actorId: voterId, actorName: "评论者" },
    });
    const n3 = await enqueueNotification({
      recipientId: authorId,
      actorId: voterId,
      eventKey: ek,
      kind: "subscribed",
      target: { topicId: tVis, actorId: voterId, actorName: "评论者" },
    });
    expect(n1!.id).toBe(n2!.id);
    expect(n2!.kind).toBe("mention");
    expect(n3!.kind).toBe("mention");
    notifIds.push(n1!.id);

    // 模拟游标标读时同时到达的新消息
    const cursorBefore = n1!.id;
    const nNew = await enqueueNotification({
      recipientId: authorId,
      actorId: recipientAId,
      eventKey: `${tag}:evt:new`,
      kind: "reply",
      target: { topicId: mainTopicId, actorId: recipientAId, actorName: "新消息者" },
    });
    notifIds.push(nNew!.id);

    await markNotificationsRead({
      userId: authorId,
      throughId: cursorBefore,
      idempotencyKey: `mr_${tag}_cursor`,
    });

    const afterMark = await listNotifications(authorId, { unreadOnly: true });
    expect(afterMark.items.map((x) => x.id)).toEqual([nNew!.id]);

    // 隐藏原主题后，通知读取绝不泄漏原标题
    await migrationPool.query(
      `UPDATE "topics" SET "status" = 'hidden' WHERE "id" = $1`,
      [tVis],
    );
    const listAll = await listNotifications(authorId);
    const hiddenItem = listAll.items.find((x) => x.id === n1!.id);
    expect(hiddenItem).toBeDefined();
    expect(hiddenItem!.available).toBe(false);
    expect(hiddenItem!.title).toBe("此内容已不可见");
    expect(hiddenItem!.excerpt).toBe("");

    // 屏蔽用户不影响系统/治理通知
    await setBlock({ userId: authorId, blockedUserId: recipientBId, enabled: true });
    const modNotice = await enqueueNotification({
      recipientId: authorId,
      actorId: recipientBId,
      eventKey: `${tag}:evt:mod`,
      kind: "moderation",
      target: { title: "重要治理通知", excerpt: "此消息不受个人屏蔽影响" },
    });
    notifIds.push(modNotice!.id);

    const afterBlock = await listNotifications(authorId);
    const foundMod = afterBlock.items.find((x) => x.id === modNotice!.id);
    expect(foundMod?.available).toBe(true);
    expect(foundMod?.title).toBe("重要治理通知");
  });
});
