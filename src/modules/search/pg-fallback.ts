import type { Pool } from "pg";
import { buildSafeSnippet, escapeLikePattern, sanitizeNumericIds } from "./text";
import {
  PG_SEARCH_STATEMENT_TIMEOUT_MS,
  SEARCH_PAGE_SIZE,
  type SearchResultItem,
} from "./types";

interface PgVerifiedTopicRow {
  id: string;
  title: string;
  body_md: string;
  category_id: string;
  category_slug: string;
  category_name: string;
  category_color: string;
  category_is_qa: boolean;
  author_id: string;
  author_username: string;
  author_display_name: string;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  reply_count: string;
  featured: boolean;
  locked: boolean;
  kind: string;
  accepted_id: string | null;
}

/**
 * 公共回表核验函数：
 * 不论 ID 来自 Meilisearch 还是其他候选源，每次返回前都必须在 PG 实时核验
 * `t.status IN ('published', 'locked') AND c.status = 'active'`，
 * 绝不信任外部索引缓存的标题、摘要或标签，彻底杜绝滞后索引泄漏隐藏内容。
 */
export async function fetchVerifiedPublicTopicsByIds(params: {
  pool: Pool;
  candidateIds: readonly string[];
  query: string;
  category?: string;
  tag?: string;
  author?: string;
}): Promise<SearchResultItem[]> {
  const cleanIds = sanitizeNumericIds(params.candidateIds);
  if (cleanIds.length === 0) return [];

  const whereParts: string[] = [
    `t."id" = ANY($1::bigint[])`,
    `t."status" IN ('published', 'locked')`,
    `c."status" = 'active'`,
  ];
  const values: unknown[] = [cleanIds];

  if (params.category) {
    values.push(params.category);
    whereParts.push(`c."slug" = $${values.length}`);
  }
  if (params.author) {
    values.push(params.author);
    whereParts.push(`u."username" = $${values.length}`);
  }
  if (params.tag) {
    values.push(params.tag);
    whereParts.push(
      `EXISTS (
         SELECT 1
         FROM "topic_tags" tt_f
         INNER JOIN "tags" tg_f ON tg_f."id" = tt_f."tag_id"
         WHERE tt_f."topic_id" = t."id"
           AND tg_f."slug" = $${values.length}
           AND tg_f."status" = 'active'
       )`,
    );
  }

  const res = await params.pool.query<PgVerifiedTopicRow>(
    `SELECT
       t."id"::text,
       t."title",
       t."body_md",
       t."category_id"::text,
       c."slug" AS category_slug,
       c."name" AS category_name,
       c."color" AS category_color,
       c."is_qa" AS category_is_qa,
       t."author_id"::text,
       u."username" AS author_username,
       u."display_name" AS author_display_name,
       t."published_at",
       t."created_at",
       t."updated_at",
       t."reply_count"::text,
       t."featured",
       t."locked",
       t."kind",
       t."accepted_id"::text
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE ${whereParts.join(" AND ")}`,
    values,
  );

  if (res.rows.length === 0) return [];

  const matchedIds = res.rows.map((r) => r.id);
  const tagMap = await loadActiveTagsForTopics(params.pool, matchedIds);
  const rowById = new Map(res.rows.map((r) => [r.id, r]));

  // 严格按候选排序顺序输出
  const ordered: SearchResultItem[] = [];
  for (const id of cleanIds) {
    const r = rowById.get(id);
    if (!r) continue;
    ordered.push(mapRowToSearchItem(r, tagMap.get(r.id) ?? [], params.query));
  }
  return ordered;
}

async function loadActiveTagsForTopics(
  pool: Pool,
  topicIds: string[],
): Promise<Map<string, Array<{ id: string; slug: string; name: string }>>> {
  const tagMap = new Map<string, Array<{ id: string; slug: string; name: string }>>();
  if (topicIds.length === 0) return tagMap;

  const tagRes = await pool.query<{
    topic_id: string;
    id: string;
    slug: string;
    name: string;
  }>(
    `SELECT tt."topic_id"::text, tg."id"::text, tg."slug", tg."name"
     FROM "topic_tags" tt
     INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
     WHERE tt."topic_id" = ANY($1::bigint[])
       AND tg."status" = 'active'
     ORDER BY tt."id" ASC`,
    [topicIds],
  );
  for (const t of tagRes.rows) {
    const arr = tagMap.get(t.topic_id) ?? [];
    arr.push({ id: t.id, slug: t.slug, name: t.name });
    tagMap.set(t.topic_id, arr);
  }
  return tagMap;
}

function mapRowToSearchItem(
  r: PgVerifiedTopicRow,
  tags: Array<{ id: string; slug: string; name: string }>,
  query: string,
): SearchResultItem {
  const pubDate = r.published_at ?? r.created_at;
  return {
    id: r.id,
    title: r.title,
    snippet: buildSafeSnippet(r.body_md, query, 180),
    category: {
      id: r.category_id,
      slug: r.category_slug,
      name: r.category_name,
      color: r.category_color,
      isQa: r.category_is_qa,
    },
    author: {
      id: r.author_id,
      username: r.author_username,
      displayName: r.author_display_name,
    },
    tags,
    publishedAt: pubDate.toISOString(),
    updatedAt: r.updated_at.toISOString(),
    replyCount: Number(r.reply_count),
    featured: r.featured,
    locked: r.locked,
    isQa: r.kind === "qa" || r.category_is_qa,
    solved: r.accepted_id !== null,
  };
}

/**
 * PG 参数化 ILIKE（转义 `%`/`_`/`\`）+ `pg_trgm` 降级搜索，强制设置 `statement_timeout`。
 */
export async function searchTopicsInPg(params: {
  pool: Pool;
  query: string;
  category?: string;
  tag?: string;
  author?: string;
  page: number;
  pageSize?: number;
  statementTimeoutMs?: number;
}): Promise<{
  items: SearchResultItem[];
  total: number;
  hasMore: boolean;
}> {
  const pageSize = params.pageSize ?? SEARCH_PAGE_SIZE;
  const page = Math.max(1, Math.trunc(params.page));
  const offset = (page - 1) * pageSize;
  const timeoutMs = Math.max(100, Math.min(10_000, Math.trunc(params.statementTimeoutMs ?? PG_SEARCH_STATEMENT_TIMEOUT_MS)));

  const escaped = escapeLikePattern(params.query.trim());
  const likePattern = `%${escaped}%`;
  const rawQuery = params.query.trim();

  const whereParts: string[] = [
    `t."status" IN ('published', 'locked')`,
    `c."status" = 'active'`,
  ];
  const filterValues: unknown[] = [likePattern, rawQuery];

  // 文本匹配：参数化 ILIKE（带 ESCAPE '\'）或 pg_trgm 相似度匹配（针对 ≥2 字符查询）
  whereParts.push(`(
    t."title" ILIKE $1 ESCAPE '\\'
    OR t."body_md" ILIKE $1 ESCAPE '\\'
    OR u."display_name" ILIKE $1 ESCAPE '\\'
    OR u."username" ILIKE $1 ESCAPE '\\'
    OR EXISTS (
      SELECT 1
      FROM "topic_tags" tt_q
      INNER JOIN "tags" tg_q ON tg_q."id" = tt_q."tag_id"
      WHERE tt_q."topic_id" = t."id"
        AND tg_q."status" = 'active'
        AND tg_q."name" ILIKE $1 ESCAPE '\\'
    )
    OR (char_length($2) >= 2 AND similarity(t."title", $2) >= 0.25)
  )`);

  if (params.category) {
    filterValues.push(params.category);
    whereParts.push(`c."slug" = $${filterValues.length}`);
  }
  if (params.author) {
    filterValues.push(params.author);
    whereParts.push(`u."username" = $${filterValues.length}`);
  }
  if (params.tag) {
    filterValues.push(params.tag);
    whereParts.push(
      `EXISTS (
         SELECT 1
         FROM "topic_tags" tt_f
         INNER JOIN "tags" tg_f ON tg_f."id" = tt_f."tag_id"
         WHERE tt_f."topic_id" = t."id"
           AND tg_f."slug" = $${filterValues.length}
           AND tg_f."status" = 'active'
       )`,
    );
  }

  const whereSql = whereParts.join(" AND ");
  const client = await params.pool.connect();

  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = '${timeoutMs}ms'`);

    const countRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       INNER JOIN "users" u ON u."id" = t."author_id"
       WHERE ${whereSql}`,
      filterValues,
    );
    const total = Number(countRes.rows[0]?.count ?? "0");

    const dataValues = [...filterValues, pageSize, offset];
    const dataRes = await client.query<PgVerifiedTopicRow>(
      `SELECT
         t."id"::text,
         t."title",
         t."body_md",
         t."category_id"::text,
         c."slug" AS category_slug,
         c."name" AS category_name,
         c."color" AS category_color,
         c."is_qa" AS category_is_qa,
         t."author_id"::text,
         u."username" AS author_username,
         u."display_name" AS author_display_name,
         t."published_at",
         t."created_at",
         t."updated_at",
         t."reply_count"::text,
         t."featured",
         t."locked",
         t."kind",
         t."accepted_id"::text
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       INNER JOIN "users" u ON u."id" = t."author_id"
       WHERE ${whereSql}
       ORDER BY
         (
           CASE WHEN t."title" ILIKE $1 ESCAPE '\\' THEN 3.0 ELSE 0.0 END
           + CASE WHEN t."body_md" ILIKE $1 ESCAPE '\\' THEN 1.0 ELSE 0.0 END
           + CASE WHEN char_length($2) >= 2 THEN similarity(t."title", $2) * 2.0 ELSE 0.0 END
         ) DESC,
         t."updated_at" DESC,
         t."id" DESC
       LIMIT $${filterValues.length + 1} OFFSET $${filterValues.length + 2}`,
      dataValues,
    );

    const tagMap = await loadActiveTagsForTopics(
      params.pool,
      dataRes.rows.map((r) => r.id),
    );
    await client.query("COMMIT");

    const items = dataRes.rows.map((r) =>
      mapRowToSearchItem(r, tagMap.get(r.id) ?? [], rawQuery),
    );
    return {
      items,
      total,
      hasMore: offset + items.length < total,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
