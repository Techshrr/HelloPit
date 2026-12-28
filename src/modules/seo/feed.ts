import type { Pool } from "pg";
import { stripMarkdownToPlainText } from "@/modules/search/text";
import { escapeXml, formatRfc822Date } from "./xml";

export interface FeedItem {
  id: string;
  title: string;
  link: string;
  guid: string;
  summary: string;
  authorName: string;
  categoryName: string;
  pubDate: Date | string;
}

export function buildRssFeedXml(params: {
  siteName: string;
  siteDescription: string;
  origin: string;
  items: readonly FeedItem[];
}): string {
  const origin = params.origin.replace(/\/+$/, "");
  const channelLink = `${origin}/`;
  const selfLink = `${origin}/feed.xml`;

  const itemsXml = params.items
    .map((item) =>
      [
        "    <item>",
        `      <title>${escapeXml(item.title)}</title>`,
        `      <link>${escapeXml(item.link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(item.guid)}</guid>`,
        `      <description>${escapeXml(item.summary)}</description>`,
        `      <category>${escapeXml(item.categoryName)}</category>`,
        `      <author>${escapeXml(item.authorName)}</author>`,
        `      <pubDate>${escapeXml(formatRfc822Date(item.pubDate))}</pubDate>`,
        "    </item>",
      ].join("\n"),
    )
    .join("\n");

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">`,
    `  <channel>`,
    `    <title>${escapeXml(params.siteName)}</title>`,
    `    <link>${escapeXml(channelLink)}</link>`,
    `    <description>${escapeXml(params.siteDescription)}</description>`,
    `    <atom:link href="${escapeXml(selfLink)}" rel="self" type="application/rss+xml" />`,
    `    <lastBuildDate>${escapeXml(formatRfc822Date(new Date()))}</lastBuildDate>`,
    ...(itemsXml ? [itemsXml] : []),
    `  </channel>`,
    `</rss>`,
  ];
  return lines.join("\n") + "\n";
}

/**
 * 从 PG 实时生成近 20 条公开新主题 RSS 2.0 XML（docs/09）。
 */
export async function generateTopicFeedXml(params: {
  pool: Pool;
  origin: string;
  siteName: string;
  siteDescription: string;
  sitePublic: boolean;
  limit?: number;
}): Promise<string> {
  if (!params.sitePublic) {
    return buildRssFeedXml({
      siteName: params.siteName,
      siteDescription: params.siteDescription,
      origin: params.origin,
      items: [],
    });
  }

  const limit = Math.max(1, Math.min(20, Math.trunc(params.limit ?? 20)));
  const origin = params.origin.replace(/\/+$/, "");

  const res = await params.pool.query<{
    id: string;
    title: string;
    body_md: string;
    published_at: Date | null;
    created_at: Date;
    cat_name: string;
    au_display_name: string;
  }>(
    `SELECT
       t."id"::text,
       t."title",
       t."body_md",
       t."published_at",
       t."created_at",
       c."name" AS cat_name,
       u."display_name" AS au_display_name
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE t."status" IN ('published', 'locked')
       AND c."status" = 'active'
     ORDER BY COALESCE(t."published_at", t."created_at") DESC, t."id" DESC
     LIMIT $1`,
    [limit],
  );

  const items: FeedItem[] = res.rows.map((r) => {
    const link = `${origin}/t/${encodeURIComponent(r.id)}`;
    return {
      id: r.id,
      title: r.title,
      link,
      guid: link,
      summary: stripMarkdownToPlainText(r.body_md).slice(0, 260),
      authorName: r.au_display_name,
      categoryName: r.cat_name,
      pubDate: r.published_at ?? r.created_at,
    };
  });

  return buildRssFeedXml({
    siteName: params.siteName,
    siteDescription: params.siteDescription,
    origin,
    items,
  });
}
