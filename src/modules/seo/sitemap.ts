import type { Pool } from "pg";
import { escapeXml, formatW3cDate } from "./xml";

export const SITEMAP_SHARD_SIZE = 10_000;

export type SitemapShardType = "site" | "categories" | "topics";

export interface SitemapIndexEntry {
  loc: string;
  lastmod?: Date | string;
}

export interface SitemapUrlEntry {
  loc: string;
  lastmod?: Date | string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: string;
}

export function buildSitemapIndexXml(entries: readonly SitemapIndexEntry[]): string {
  const body = entries
    .map((entry) => {
      const parts = [`    <loc>${escapeXml(entry.loc)}</loc>`];
      if (entry.lastmod) {
        parts.push(`    <lastmod>${escapeXml(formatW3cDate(entry.lastmod))}</lastmod>`);
      }
      return `  <sitemap>\n${parts.join("\n")}\n  </sitemap>`;
    })
    .join("\n");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    ...(body ? [body] : []),
    `</sitemapindex>`,
  ].join("\n") + "\n";
}

export function buildUrlSetXml(entries: readonly SitemapUrlEntry[]): string {
  const body = entries
    .map((entry) => {
      const parts = [`    <loc>${escapeXml(entry.loc)}</loc>`];
      if (entry.lastmod) {
        parts.push(`    <lastmod>${escapeXml(formatW3cDate(entry.lastmod))}</lastmod>`);
      }
      if (entry.changefreq) {
        parts.push(`    <changefreq>${entry.changefreq}</changefreq>`);
      }
      if (entry.priority) {
        parts.push(`    <priority>${entry.priority}</priority>`);
      }
      return `  <url>\n${parts.join("\n")}\n  </url>`;
    })
    .join("\n");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    ...(body ? [body] : []),
    `</urlset>`,
  ].join("\n") + "\n";
}

/**
 * 动态生成 sitemapindex XML（站点/分类/主题分片，每片 10000，仅统计公开可见资源）。
 */
export async function generateSitemapIndexXml(params: {
  pool: Pool;
  origin: string;
  sitePublic: boolean;
  shardSize?: number;
}): Promise<string> {
  if (!params.sitePublic) {
    return buildSitemapIndexXml([]);
  }
  const shardSize = Math.max(1, Math.min(SITEMAP_SHARD_SIZE, Math.trunc(params.shardSize ?? SITEMAP_SHARD_SIZE)));
  const origin = params.origin.replace(/\/+$/, "");

  const [catCountRes, topicCountRes, topicLastRes] = await Promise.all([
    params.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "categories" WHERE "status" = 'active'`,
    ),
    params.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."status" IN ('published', 'locked')
         AND c."status" = 'active'`,
    ),
    params.pool.query<{ lastmod: Date | null }>(
      `SELECT MAX(GREATEST(
         t."updated_at",
         COALESCE(
           (
             SELECT MAX(COALESCE(cm."published_at", cm."created_at"))
             FROM "comments" cm
             WHERE cm."topic_id" = t."id"
               AND cm."status" = 'published'
               AND NOT cm."collapsed"
               AND NOT cm."demoted"
               AND NOT cm."activity_phrase"
           ),
           t."updated_at"
         )
       )) AS lastmod
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."status" IN ('published', 'locked')
         AND c."status" = 'active'`,
    ),
  ]);

  const catCount = Number(catCountRes.rows[0]?.count ?? "0");
  const topicCount = Number(topicCountRes.rows[0]?.count ?? "0");
  const latestMod = topicLastRes.rows[0]?.lastmod ?? undefined;

  const entries: SitemapIndexEntry[] = [
    {
      loc: `${origin}/sitemap.xml?type=site&page=1`,
      lastmod: latestMod,
    },
  ];

  const catShards = Math.max(0, Math.ceil(catCount / shardSize));
  for (let p = 1; p <= catShards; p += 1) {
    entries.push({
      loc: `${origin}/sitemap.xml?type=categories&page=${p}`,
    });
  }

  const topicShards = Math.max(0, Math.ceil(topicCount / shardSize));
  for (let p = 1; p <= topicShards; p += 1) {
    entries.push({
      loc: `${origin}/sitemap.xml?type=topics&page=${p}`,
      lastmod: latestMod,
    });
  }

  return buildSitemapIndexXml(entries);
}

/**
 * 动态生成指定分片的 urlset XML（严格只包含公开可见站点页、active 分类、PublicTopic）。
 */
export async function generateSitemapShardXml(params: {
  pool: Pool;
  origin: string;
  sitePublic: boolean;
  type: SitemapShardType;
  page: number;
  shardSize?: number;
}): Promise<string> {
  if (!params.sitePublic) {
    return buildUrlSetXml([]);
  }
  const shardSize = Math.max(1, Math.min(SITEMAP_SHARD_SIZE, Math.trunc(params.shardSize ?? SITEMAP_SHARD_SIZE)));
  const page = Math.max(1, Math.trunc(params.page));
  const offset = (page - 1) * shardSize;
  const origin = params.origin.replace(/\/+$/, "");

  if (params.type === "site") {
    if (page !== 1) return buildUrlSetXml([]);
    return buildUrlSetXml([
      { loc: `${origin}/`, changefreq: "hourly", priority: "1.0" },
      { loc: `${origin}/rankings`, changefreq: "daily", priority: "0.6" },
      { loc: `${origin}/giveaways`, changefreq: "daily", priority: "0.6" },
      { loc: `${origin}/about`, changefreq: "monthly", priority: "0.4" },
      { loc: `${origin}/legal/terms`, changefreq: "monthly", priority: "0.3" },
      { loc: `${origin}/legal/privacy`, changefreq: "monthly", priority: "0.3" },
    ]);
  }

  if (params.type === "categories") {
    const res = await params.pool.query<{
      slug: string;
      lastmod: Date;
    }>(
      `SELECT c."slug", c."updated_at" AS lastmod
       FROM "categories" c
       WHERE c."status" = 'active'
       ORDER BY c."position" ASC, c."id" ASC
       LIMIT $1 OFFSET $2`,
      [shardSize, offset],
    );
    return buildUrlSetXml(
      res.rows.map((r) => ({
        loc: `${origin}/c/${encodeURIComponent(r.slug)}`,
        lastmod: r.lastmod,
        changefreq: "daily",
        priority: "0.8",
      })),
    );
  }

  // topics 分片：仅公开主题，lastmod 取实质编辑或新公开非折叠非口令回复
  const res = await params.pool.query<{
    id: string;
    lastmod: Date;
  }>(
    `SELECT
       t."id"::text,
       GREATEST(
         t."updated_at",
         COALESCE(
           (
             SELECT MAX(COALESCE(cm."published_at", cm."created_at"))
             FROM "comments" cm
             WHERE cm."topic_id" = t."id"
               AND cm."status" = 'published'
               AND NOT cm."collapsed"
               AND NOT cm."demoted"
               AND NOT cm."activity_phrase"
           ),
           t."updated_at"
         )
       ) AS lastmod
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE t."status" IN ('published', 'locked')
       AND c."status" = 'active'
     ORDER BY t."id" ASC
     LIMIT $1 OFFSET $2`,
    [shardSize, offset],
  );

  return buildUrlSetXml(
    res.rows.map((r) => ({
      loc: `${origin}/t/${encodeURIComponent(r.id)}`,
      lastmod: r.lastmod,
      changefreq: "weekly",
      priority: "0.7",
    })),
  );
}
