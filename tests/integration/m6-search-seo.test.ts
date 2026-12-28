import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeAllPools } from "@/db/client";
import { GET as mdGet } from "@/app/api/topics/[id]/md/route";
import { GET as ogGet } from "@/app/api/og/topic/[id]/route";
import { GET as robotsGet } from "@/app/robots.txt/route";
import { GET as sitemapGet } from "@/app/sitemap.xml/route";
import { GET as llmsGet } from "@/app/llms.txt/route";
import { GET as feedGet } from "@/app/feed.xml/route";
import { GET as searchApiGet } from "@/app/api/search/route";
import {
  configureTopicIndex,
  createHttpMeiliSearchAdapter,
  createMeiliClient,
  getMeiliConfig,
  reindexAllTopicsAtomic,
  resetMeiliCircuitBreaker,
  searchTopics,
  upsertTopicDocument,
  type MeiliSearchAdapter,
  type MeiliTopicDocument,
} from "@/modules/search";
import {
  buildTopicJsonLd,
  OG_HEIGHT,
  OG_WIDTH,
  safeJsonLdStringify,
} from "@/modules/seo";

function loadDotEnvIfPresent(repoRoot: string): void {
  const envPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    process.env[key] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
}

describe("M6 检索降级、滞后回表防泄漏、SEO/GEO/MD/Feed/OG 集成测试 (Q041–Q043)", () => {
  const runId = crypto.randomBytes(4).toString("hex");
  const secretMarker = `SECRET_LEAK_GUARD_${runId}`;
  const publicMarker = `PUB_MARKER_${runId}`;
  const tempIndexName = `topics_m6_test_${runId}`;

  let pool: Pool;
  let meiliAvailable = false;

  const createdUserIds: string[] = [];
  const createdCategoryIds: string[] = [];
  const createdTagIds: string[] = [];
  const createdTopicIds: string[] = [];
  const createdCommentIds: string[] = [];

  let userId = "";
  let answerUserId = "";
  let publicCatId = "";
  let publicCatSlug = "";
  let hiddenCatId = "";
  let qaCatId = "";
  let tagId = "";
  let tagSlug = "";

  let publicTopicId = "";
  let hiddenTopicId = "";
  let topicInHiddenCatId = "";
  let qaTopicId = "";
  let acceptedCommentId = "";
  let collapsedCommentId = "";
  let phraseCommentId = "";

  const paginatedTopicIds: string[] = [];

  beforeAll(async () => {
    loadDotEnvIfPresent(process.cwd());
    pool = new Pool({ connectionString: process.env.DATABASE_URL });

    // 检查 Meilisearch 是否可达（CI 环境缺失关键依赖必须显式失败，禁静默跳过）
    const cfg = getMeiliConfig();
    if (cfg.url && cfg.indexKey) {
      try {
        const res = await fetch(`${cfg.url}/health`, {
          signal: AbortSignal.timeout(1500),
        });
        meiliAvailable = res.ok;
      } catch {
        meiliAvailable = false;
      }
    }
    if (!meiliAvailable && process.env.CI === "true") {
      throw new Error(
        `CI 环境要求 Meilisearch 可达且配置了索引密钥（MEILISEARCH_URL=${cfg.url ?? "<empty>"}）`,
      );
    }

    // 创建测试用户
    const u1 = await pool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, 'user', 'active', now() - interval '1 day')
       RETURNING "id"::text`,
      [`m6_op_${runId}`, `m6_op_${runId}@example.invalid`, `m6_op_${runId}@example.invalid`, `M6楼主_${runId}`],
    );
    userId = u1.rows[0]!.id;
    createdUserIds.push(userId);

    const u2 = await pool.query<{ id: string }>(
      `INSERT INTO "users" ("username", "email", "email_key", "display_name", "role", "status", "sandbox_until")
       VALUES ($1, $2, $3, $4, 'user', 'active', now() - interval '1 day')
       RETURNING "id"::text`,
      [`m6_ans_${runId}`, `m6_ans_${runId}@example.invalid`, `m6_ans_${runId}@example.invalid`, `M6答主_${runId}`],
    );
    answerUserId = u2.rows[0]!.id;
    createdUserIds.push(answerUserId);

    // 分类：公开 / 隐藏 / 问答
    publicCatSlug = `m6-pub-${runId}`;
    const c1 = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '公开测试分类', 'message-square', '#334155', 900, false, 'active')
       RETURNING "id"::text`,
      [publicCatSlug, `M6公开_${runId}`],
    );
    publicCatId = c1.rows[0]!.id;
    createdCategoryIds.push(publicCatId);

    const c2 = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '隐藏测试分类', 'lock', '#64748b', 901, false, 'hidden')
       RETURNING "id"::text`,
      [`m6-hid-${runId}`, `M6隐藏_${runId}`],
    );
    hiddenCatId = c2.rows[0]!.id;
    createdCategoryIds.push(hiddenCatId);

    const c3 = await pool.query<{ id: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, '问答测试分类', 'help-circle', '#2563eb', 902, true, 'active')
       RETURNING "id"::text`,
      [`m6-qa-${runId}`, `M6问答_${runId}`],
    );
    qaCatId = c3.rows[0]!.id;
    createdCategoryIds.push(qaCatId);

    // 标签
    tagSlug = `m6tag-${runId}`;
    const tg = await pool.query<{ id: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status")
       VALUES ($1, $2, 1, 'active')
       RETURNING "id"::text`,
      [tagSlug, `M6标签${runId}`],
    );
    tagId = tg.rows[0]!.id;
    createdTagIds.push(tagId);

    // 1. 公开精华主题
    const tPub = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "featured", "published_at")
       VALUES ($1, $2, $3, $4, '<p>公开正文</p>', 'discussion', 'published', true, now())
       RETURNING "id"::text`,
      [
        publicCatId,
        userId,
        `公开主题 ${publicMarker} <script>alert(1)</script>`,
        `这是包含 ${publicMarker} 以及 100%_special 的公开正文内容，用于验证搜索、MD、Feed、OG 与 JSON-LD。`,
      ],
    );
    publicTopicId = tPub.rows[0]!.id;
    createdTopicIds.push(publicTopicId);
    await pool.query(
      `INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2)`,
      [publicTopicId, tagId],
    );

    // 2. 隐藏主题（含唯一特征字符串 secretMarker）
    const tHid = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "featured", "published_at")
       VALUES ($1, $2, $3, $4, '<p>隐藏</p>', 'discussion', 'hidden', true, now())
       RETURNING "id"::text`,
      [
        publicCatId,
        userId,
        `绝密隐藏标题 ${secretMarker}`,
        `这段正文包含唯一敏感字符串 ${secretMarker}，任何公开输出都不允许出现！`,
      ],
    );
    hiddenTopicId = tHid.rows[0]!.id;
    createdTopicIds.push(hiddenTopicId);

    // 3. 隐藏分类下的 published 主题（同样不得泄漏）
    const tHidCat = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, $4, '<p>隐分</p>', 'discussion', 'published', now())
       RETURNING "id"::text`,
      [
        hiddenCatId,
        userId,
        `隐藏分类主题 ${secretMarker}_CAT`,
        `隐藏分类中的正文 ${secretMarker}_CAT`,
      ],
    );
    topicInHiddenCatId = tHidCat.rows[0]!.id;
    createdTopicIds.push(topicInHiddenCatId);

    // 4. 问答主题 + 采纳回复 + 折叠回复 + 口令回复
    const tQa = await pool.query<{ id: string }>(
      `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
       VALUES ($1, $2, $3, $4, '<p>问答</p>', 'qa', 'published', now())
       RETURNING "id"::text`,
      [qaCatId, userId, `M6 问答主题 ${publicMarker}`, `这是一个包含 ${publicMarker} 的真实问答帖。`],
    );
    qaTopicId = tQa.rows[0]!.id;
    createdTopicIds.push(qaTopicId);

    const cmAcc = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "likes", "hot_score", "published_at")
       VALUES ($1, $2, 1, '这是被采纳的公开标准回答。', '<p>采纳</p>', 'published', 8, 12.00, now())
       RETURNING "id"::text`,
      [qaTopicId, answerUserId],
    );
    acceptedCommentId = cmAcc.rows[0]!.id;
    createdCommentIds.push(acceptedCommentId);

    const cmCol = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "collapsed", "hot_score", "published_at")
       VALUES ($1, $2, 2, $3, '<p>折叠</p>', 'published', true, 50.00, now())
       RETURNING "id"::text`,
      [qaTopicId, answerUserId, `FOLDED_${secretMarker}`],
    );
    collapsedCommentId = cmCol.rows[0]!.id;
    createdCommentIds.push(collapsedCommentId);

    const cmPhrase = await pool.query<{ id: string }>(
      `INSERT INTO "comments" ("topic_id", "author_id", "floor", "body_md", "body_html", "status", "activity_phrase", "hot_score", "published_at")
       VALUES ($1, $2, 3, $3, '<p>口令</p>', 'published', true, 60.00, now())
       RETURNING "id"::text`,
      [qaTopicId, answerUserId, `PHRASE_${secretMarker}`],
    );
    phraseCommentId = cmPhrase.rows[0]!.id;
    createdCommentIds.push(phraseCommentId);

    await pool.query(
      `UPDATE "topics" SET "accepted_id" = $2, "last_floor" = 3, "reply_count" = 3 WHERE "id" = $1`,
      [qaTopicId, acceptedCommentId],
    );

    // 5. 创建 36 条用于验证 PG 降级分页（35 条/页）
    const pageMarker = `PAGINATION_${runId}`;
    for (let i = 1; i <= 36; i += 1) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO "topics" ("category_id", "author_id", "title", "body_md", "body_html", "kind", "status", "published_at")
         VALUES ($1, $2, $3, $4, '<p>page</p>', 'discussion', 'published', now() - ($5 || ' seconds')::interval)
         RETURNING "id"::text`,
        [publicCatId, userId, `${pageMarker} 第${i}条`, `分页测试内容 ${pageMarker} 编号 ${i}`, String(i)],
      );
      paginatedTopicIds.push(r.rows[0]!.id);
      createdTopicIds.push(r.rows[0]!.id);
    }
  });

  afterAll(async () => {
    resetMeiliCircuitBreaker();

    // 清理临时 Meilisearch 测试索引（不触碰正式 topics 索引）
    if (meiliAvailable) {
      const cfg = getMeiliConfig();
      if (cfg.url && cfg.indexKey) {
        const client = createMeiliClient(cfg.url, cfg.indexKey);
        await client.deleteIndex(tempIndexName).then((t) => client.tasks.waitForTask(t.taskUid)).catch(() => {});
      }
    }

    // 精确清理 PG 数据（按外键逆序）
    if (createdTopicIds.length > 0) {
      await pool.query(`UPDATE "topics" SET "accepted_id" = NULL, "recommended_id" = NULL WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
      await pool.query(`DELETE FROM "topic_tags" WHERE "topic_id" = ANY($1::bigint[])`, [createdTopicIds]);
    }
    if (createdCommentIds.length > 0) {
      await pool.query(`DELETE FROM "comments" WHERE "id" = ANY($1::bigint[])`, [createdCommentIds]);
    }
    if (createdTopicIds.length > 0) {
      await pool.query(`DELETE FROM "topics" WHERE "id" = ANY($1::bigint[])`, [createdTopicIds]);
    }
    if (createdTagIds.length > 0) {
      await pool.query(`DELETE FROM "tags" WHERE "id" = ANY($1::bigint[])`, [createdTagIds]);
    }
    if (createdCategoryIds.length > 0) {
      await pool.query(`DELETE FROM "categories" WHERE "id" = ANY($1::bigint[])`, [createdCategoryIds]);
    }
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM "users" WHERE "id" = ANY($1::bigint[])`, [createdUserIds]);
    }

    await pool.end();
    await closeAllPools();
  });

  it("关闭 Meilisearch 自动降级 PG：精确过滤、通配符转义与 35 条/页真实分页", async () => {
    const res1 = await searchTopics(
      { q: `PAGINATION_${runId}`, category: publicCatSlug, author: `m6_op_${runId}`, page: 1 },
      { pool, disableMeili: true, sitePublicOverride: true },
    );
    expect(res1.degraded).toBe(true);
    expect(res1.engine).toBe("pg_fallback");
    expect(res1.items.length).toBe(35);
    expect(res1.hasMore).toBe(true);
    expect(res1.total).toBe(36);

    const res2 = await searchTopics(
      { q: `PAGINATION_${runId}`, category: publicCatSlug, author: `m6_op_${runId}`, page: 2 },
      { pool, disableMeili: true, sitePublicOverride: true },
    );
    expect(res2.degraded).toBe(true);
    expect(res2.items.length).toBe(1);
    expect(res2.hasMore).toBe(false);

    // 转义 ILIKE 通配符：% 不应匹配全库
    const escapedRes = await searchTopics(
      { q: "100%_special", category: publicCatSlug, page: 1 },
      { pool, disableMeili: true, sitePublicOverride: true },
    );
    expect(escapedRes.items.some((i) => i.id === publicTopicId)).toBe(true);

    const tagFiltered = await searchTopics(
      { q: publicMarker, tag: tagSlug, page: 1 },
      { pool, disableMeili: true, sitePublicOverride: true },
    );
    expect(tagFiltered.items.map((i) => i.id)).toEqual([publicTopicId]);
  });

  it("Meilisearch 250ms 超时时自动降级 PG 且返回 degraded: true", async () => {
    const slowAdapter: MeiliSearchAdapter = {
      async searchTopicIds() {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return { ids: [publicTopicId], estimatedTotalHits: 1 };
      },
    };
    const start = Date.now();
    const res = await searchTopics(
      { q: publicMarker, page: 1 },
      {
        pool,
        meiliAdapter: slowAdapter,
        timeoutMs: 250,
        bypassCircuitBreaker: true,
        sitePublicOverride: true,
      },
    );
    expect(Date.now() - start).toBeLessThan(1500);
    expect(res.degraded).toBe(true);
    expect(res.degradeReason).toBe("timeout");
    expect(res.engine).toBe("pg_fallback");
    expect(res.items.some((i) => i.id === publicTopicId)).toBe(true);
  });

  it("滞后索引注入隐藏主题 ID 后，回表核验严格丢弃且不返回未复核 total", async () => {
    const staleAdapter: MeiliSearchAdapter = {
      async searchTopicIds() {
        return {
          ids: [hiddenTopicId, topicInHiddenCatId, publicTopicId],
          estimatedTotalHits: 999,
        };
      },
    };
    const res = await searchTopics(
      { q: secretMarker, page: 1 },
      {
        pool,
        meiliAdapter: staleAdapter,
        bypassCircuitBreaker: true,
        sitePublicOverride: true,
      },
    );
    expect(res.engine).toBe("meilisearch");
    expect(res.total).toBeNull(); // 绝不返回未复核的 estimatedTotalHits=999
    expect(res.items.map((i) => i.id)).toEqual([publicTopicId]);
    expect(JSON.stringify(res)).not.toContain(secretMarker);
  });

  it("原子重建索引 + 真实 Meilisearch 检索与滞后防泄漏", async () => {
    if (!meiliAvailable) return;
    const cfg = getMeiliConfig();

    // 1. 原子重建
    const rebuild = await reindexAllTopicsAtomic({
      pool,
      host: cfg.url!,
      apiKey: cfg.indexKey!,
      indexName: tempIndexName,
      batchSize: 50,
    });
    expect(rebuild.swapped).toBe(true);
    expect(rebuild.indexedCount).toBeGreaterThanOrEqual(38);

    // 2. 主动注入隐藏主题模拟滞后索引
    const client = createMeiliClient(cfg.url!, cfg.indexKey!);
    await configureTopicIndex(client.index<MeiliTopicDocument>(tempIndexName));
    await upsertTopicDocument(
      {
        id: hiddenTopicId,
        title: `绝密隐藏标题 ${secretMarker}`,
        bodyText: secretMarker,
        categorySlug: publicCatSlug,
        categoryName: `M6公开_${runId}`,
        tagSlugs: [],
        tagNames: [],
        authorUsername: `m6_op_${runId}`,
        authorDisplayName: `M6楼主_${runId}`,
        publishedAtMs: Date.now(),
        updatedAtMs: Date.now(),
        version: 1,
      },
      { host: cfg.url!, apiKey: cfg.indexKey!, indexName: tempIndexName },
    );

    const adapter = createHttpMeiliSearchAdapter({
      host: cfg.url!,
      apiKey: cfg.searchKey,
      indexName: tempIndexName,
    });

    const res = await searchTopics(
      { q: secretMarker, page: 1 },
      {
        pool,
        meiliAdapter: adapter,
        timeoutMs: 250,
        bypassCircuitBreaker: true,
        sitePublicOverride: true,
      },
    );
    expect(res.engine).toBe("meilisearch");
    expect(res.items.length).toBe(0);
    expect(res.total).toBeNull();
    expect(JSON.stringify(res)).not.toContain(secretMarker);
  });

  it("全链路零泄漏：私密默认防护 + 公开模式 PG 搜索 / API 搜索 / Sitemap / Feed / llms.txt / MD / OG / JSON-LD", async () => {
    // 读取原 settings.site 行以便测试结束精确还原
    const origSiteRes = await pool.query<{ id: string; value: Record<string, unknown> }>(
      `SELECT "id"::text, "value" FROM "settings" WHERE "config_key" = 'site' AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    );
    const origSite = origSiteRes.rows[0];
    if (!origSite) {
      throw new Error("缺少已发布的 settings.site 行");
    }

    // A. 若当前为私密模式，先验证全部对外入口严格封闭零泄漏
    if (origSite.value.public === false) {
      const privSm = await sitemapGet(new Request("http://127.0.0.1:3000/sitemap.xml"));
      expect(privSm.status).toBe(200);
      expect(await privSm.text()).not.toContain("type=topics");

      const privMd = await mdGet(
        new Request(`http://127.0.0.1:3000/api/topics/${publicTopicId}/md`),
        { params: Promise.resolve({ id: publicTopicId }) },
      );
      expect(privMd.status).toBe(404);
      expect(privMd.headers.get("Vary")).toContain("Accept");

      const privOg = await ogGet(
        new Request(`http://127.0.0.1:3000/api/og/topic/${publicTopicId}`),
        { params: Promise.resolve({ id: publicTopicId }) },
      );
      expect(privOg.status).toBe(404);

      const privRobots = await robotsGet();
      expect(await privRobots.text()).toContain("User-agent: *\nDisallow: /");

      const privSearch = await searchApiGet(
        new Request(`http://127.0.0.1:3000/api/search?q=${encodeURIComponent(publicMarker)}`),
      );
      const privSearchJson = (await privSearch.json()) as {
        ok: boolean;
        data: { items: unknown[]; engine: string };
      };
      expect(privSearchJson.data.engine).toBe("site_private");
      expect(privSearchJson.data.items).toEqual([]);
    }

    // B. 临时切换为公开模式，实测全链路路由；finally 中精确还原原配置
    await pool.query(`UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`, [
      origSite.id,
      JSON.stringify({ ...origSite.value, public: true }),
    ]);

    try {
      // 1. PG 搜索 API
      const apiRes = await searchApiGet(
        new Request(`http://127.0.0.1:3000/api/search?q=${encodeURIComponent(secretMarker)}`),
      );
      expect(apiRes.status).toBe(200);
      expect(apiRes.headers.get("X-Robots-Tag")).toContain("noindex");
      const apiBody = await apiRes.text();
      expect(apiBody).not.toContain(secretMarker);

      // 2. 空搜索关键词返 400
      const badSearch = await searchApiGet(new Request("http://127.0.0.1:3000/api/search?q="));
      expect(badSearch.status).toBe(400);

      // 3. Sitemap 索引与分片
      const smIndexRes = await sitemapGet(new Request("http://127.0.0.1:3000/sitemap.xml"));
      expect(smIndexRes.status).toBe(200);
      expect(await smIndexRes.text()).toContain("type=topics&amp;page=1");

      const smTopicsRes = await sitemapGet(
        new Request("http://127.0.0.1:3000/sitemap.xml?type=topics&page=1"),
      );
      const smTopicsXml = await smTopicsRes.text();
      expect(smTopicsXml).toContain(`/t/${publicTopicId}`);
      expect(smTopicsXml).not.toContain(`/t/${hiddenTopicId}`);
      expect(smTopicsXml).not.toContain(`/t/${topicInHiddenCatId}`);

      const smCatsRes = await sitemapGet(
        new Request("http://127.0.0.1:3000/sitemap.xml?type=categories&page=1"),
      );
      const smCatsXml = await smCatsRes.text();
      expect(smCatsXml).toContain(`/c/${publicCatSlug}`);
      expect(smCatsXml).not.toContain(`/c/m6-hid-${runId}`);

      // 4. robots.txt
      const robotsRes = await robotsGet();
      expect(robotsRes.status).toBe(200);
      const robotsTxt = await robotsRes.text();
      expect(robotsTxt).toContain("Disallow: /admin");
      expect(robotsTxt).not.toContain("Disallow: /search");

      // 5. llms.txt
      const llmsRes = await llmsGet();
      expect(llmsRes.status).toBe(200);
      const llmsTxt = await llmsRes.text();
      expect(llmsTxt).toContain(publicCatSlug);
      expect(llmsTxt).not.toContain(secretMarker);
      expect(llmsTxt).not.toContain(`m6-hid-${runId}`);

      // 6. RSS feed.xml
      const feedRes = await feedGet();
      expect(feedRes.status).toBe(200);
      const feedXml = await feedRes.text();
      expect(feedXml).toContain(`/t/${publicTopicId}`);
      expect(feedXml).not.toContain(secretMarker);
      expect(feedXml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

      // 7. Markdown 镜像（公开 200 + 保留追加 Vary: Accept + 剔除折叠与口令；隐藏 404 + Vary: Accept）
      const mdPubRes = await mdGet(
        new Request(`http://127.0.0.1:3000/api/topics/${qaTopicId}/md`, {
          headers: { "x-original-vary": "Accept-Encoding" },
        }),
        { params: Promise.resolve({ id: qaTopicId }) },
      );
      expect(mdPubRes.status).toBe(200);
      expect(mdPubRes.headers.get("Content-Type")).toContain("text/markdown; charset=utf-8");
      expect(mdPubRes.headers.get("Vary")).toBe("Accept-Encoding, Accept");
      const mdPubText = await mdPubRes.text();
      expect(mdPubText).toContain("这是被采纳的公开标准回答。");
      expect(mdPubText).toContain("#floor-1");
      expect(mdPubText).not.toContain(`FOLDED_${secretMarker}`);
      expect(mdPubText).not.toContain(`PHRASE_${secretMarker}`);

      const mdHidRes = await mdGet(
        new Request(`http://127.0.0.1:3000/api/topics/${hiddenTopicId}/md`),
        { params: Promise.resolve({ id: hiddenTopicId }) },
      );
      expect(mdHidRes.status).toBe(404);
      expect(mdHidRes.headers.get("Vary")).toContain("Accept");
      expect(await mdHidRes.text()).not.toContain(secretMarker);

      // 8. OG 动态 PNG（公开 1200x630 PNG；隐藏 404）
      const ogPubRes = await ogGet(
        new Request(`http://127.0.0.1:3000/api/og/topic/${publicTopicId}`),
        { params: Promise.resolve({ id: publicTopicId }) },
      );
      expect(ogPubRes.status).toBe(200);
      expect(ogPubRes.headers.get("Content-Type")).toBe("image/png");
      const ogBuf = Buffer.from(await ogPubRes.arrayBuffer());
      const ogMeta = await sharp(ogBuf).metadata();
      expect(ogMeta.format).toBe("png");
      expect(ogMeta.width).toBe(OG_WIDTH);
      expect(ogMeta.height).toBe(OG_HEIGHT);

      const ogHidRes = await ogGet(
        new Request(`http://127.0.0.1:3000/api/og/topic/${hiddenTopicId}`),
        { params: Promise.resolve({ id: hiddenTopicId }) },
      );
      expect(ogHidRes.status).toBe(404);

      // 9. JSON-LD 零泄漏与 < 转义
      const hidLd = buildTopicJsonLd({
        origin: "http://127.0.0.1:3000",
        siteName: "OpenForum",
        topicId: hiddenTopicId,
        title: secretMarker,
        text: secretMarker,
        topicStatus: "hidden",
        categoryStatus: "active",
        sitePublic: true,
        isQa: false,
        acceptedId: null,
        authorName: "op",
        authorUrl: "http://127.0.0.1:3000/u/op",
        publishedAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
        likes: 0,
        replyCount: 0,
        visibleAnswers: [],
      });
      expect(hidLd).toBeNull();

      const pubLd = buildTopicJsonLd({
        origin: "http://127.0.0.1:3000",
        siteName: "OpenForum",
        topicId: publicTopicId,
        title: `公开主题 ${publicMarker} <script>alert(1)</script>`,
        text: "text",
        topicStatus: "published",
        categoryStatus: "active",
        sitePublic: true,
        isQa: false,
        acceptedId: null,
        authorName: "op",
        authorUrl: "http://127.0.0.1:3000/u/op",
        publishedAtIso: new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
        likes: 0,
        replyCount: 0,
        visibleAnswers: [],
      });
      const serialized = safeJsonLdStringify(pubLd);
      expect(serialized).not.toContain("<script>");
      expect(serialized).toContain("\\u003cscript\\u003e");
    } finally {
      await pool.query(`UPDATE "settings" SET "value" = $2::jsonb WHERE "id" = $1`, [
        origSite.id,
        JSON.stringify(origSite.value),
      ]);
    }
  });
});
