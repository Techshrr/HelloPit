import type { Pool } from "pg";
import { stripMarkdownToPlainText } from "@/modules/search/text";
import { floorToPage } from "@/modules/community-read/pagination";

/**
 * YAML 安全双引号标量序列化：
 * 转义反斜杠、双引号、换行、回车、制表及控制字符，杜绝 frontmatter 注入（如 `---`、`key: val`）。
 */
export function yamlQuote(value: string): string {
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return JSON.stringify(cleaned);
}

export interface TopicMarkdownExcerpt {
  kind: "accepted" | "hot";
  floor: number;
  authorName: string;
  excerpt: string;
  likes: number;
  url: string;
}

export interface TopicMarkdownData {
  id: string;
  title: string;
  authorName: string;
  authorUsername: string;
  categoryName: string;
  categorySlug: string;
  tags: readonly string[];
  canonicalUrl: string;
  publishedAtIso: string;
  updatedAtIso: string;
  bodyMd: string;
  excerpts: readonly TopicMarkdownExcerpt[];
}

export function formatTopicMarkdownDocument(data: TopicMarkdownData): string {
  const tagsYaml =
    data.tags.length > 0
      ? `[${data.tags.map((t) => yamlQuote(t)).join(", ")}]`
      : "[]";

  const lines: string[] = [
    "---",
    `title: ${yamlQuote(data.title)}`,
    `author: ${yamlQuote(data.authorName)}`,
    `authorUsername: ${yamlQuote(data.authorUsername)}`,
    `category: ${yamlQuote(data.categoryName)}`,
    `categorySlug: ${yamlQuote(data.categorySlug)}`,
    `tags: ${tagsYaml}`,
    `url: ${yamlQuote(data.canonicalUrl)}`,
    `publishedAt: ${yamlQuote(data.publishedAtIso)}`,
    `updatedAt: ${yamlQuote(data.updatedAtIso)}`,
    "---",
    "",
    `# ${data.title.replace(/[\r\n]+/g, " ")}`,
    "",
    data.bodyMd.trim(),
  ];

  if (data.excerpts.length > 0) {
    lines.push("", "---", "", "## 精选摘录");
    for (const ex of data.excerpts) {
      const label = ex.kind === "accepted" ? "已采纳回答" : "热评";
      lines.push(
        "",
        `### ${label} · #${ex.floor}（${ex.authorName}）`,
        "",
        `> ${ex.excerpt.replace(/\r?\n/g, "\n> ")}`,
        "",
        `原楼层链接：${ex.url}`,
      );
    }
  }

  lines.push("", `原文链接：${data.canonicalUrl}`, "");
  return lines.join("\n");
}

/**
 * 从 PG 实时加载公开主题并构建 Markdown 镜像。
 * 隐藏/移除/删除/待审主题、非 active 分类或私密站点统一返回 null（调用方返 404）。
 * 采纳与热评摘录严格剔除 collapsed、demoted、activity_phrase 与非 published 回复。
 */
export async function loadPublicTopicMarkdown(params: {
  pool: Pool;
  topicId: string;
  origin: string;
  sitePublic: boolean;
}): Promise<string | null> {
  if (!params.sitePublic) return null;
  if (!/^[1-9][0-9]*$/.test(params.topicId)) return null;

  const topicRes = await params.pool.query<{
    id: string;
    title: string;
    body_md: string;
    status: string;
    accepted_id: string | null;
    published_at: Date | null;
    created_at: Date;
    updated_at: Date;
    cat_name: string;
    cat_slug: string;
    cat_status: string;
    au_username: string;
    au_display_name: string;
  }>(
    `SELECT
       t."id"::text,
       t."title",
       t."body_md",
       t."status",
       t."accepted_id"::text,
       t."published_at",
       t."created_at",
       t."updated_at",
       c."name" AS cat_name,
       c."slug" AS cat_slug,
       c."status" AS cat_status,
       u."username" AS au_username,
       u."display_name" AS au_display_name
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE t."id" = $1
       AND t."status" IN ('published', 'locked')
       AND c."status" = 'active'
     LIMIT 1`,
    [params.topicId],
  );

  const t = topicRes.rows[0];
  if (!t) return null;

  const origin = params.origin.replace(/\/+$/, "");
  const canonicalUrl = `${origin}/t/${encodeURIComponent(t.id)}`;

  const [tagRes, commentRes] = await Promise.all([
    params.pool.query<{ name: string }>(
      `SELECT tg."name"
       FROM "topic_tags" tt
       INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
       WHERE tt."topic_id" = $1 AND tg."status" = 'active'
       ORDER BY tt."id" ASC`,
      [t.id],
    ),
    params.pool.query<{
      id: string;
      floor: string;
      body_md: string;
      likes: string;
      hot_score: string;
      display_name: string;
    }>(
      `SELECT
         cm."id"::text,
         cm."floor"::text,
         cm."body_md",
         cm."likes"::text,
         cm."hot_score"::text,
         u."display_name"
       FROM "comments" cm
       INNER JOIN "users" u ON u."id" = cm."author_id"
       WHERE cm."topic_id" = $1
         AND cm."status" = 'published'
         AND NOT cm."collapsed"
         AND NOT cm."demoted"
         AND NOT cm."activity_phrase"
         AND cm."floor" IS NOT NULL
         AND ($2::bigint IS NOT NULL AND cm."id" = $2::bigint OR cm."hot_score" >= 5)
       ORDER BY
         CASE WHEN $2::bigint IS NOT NULL AND cm."id" = $2::bigint THEN 0 ELSE 1 END,
         cm."hot_score" DESC,
         cm."floor" ASC
       LIMIT 4`,
      [t.id, t.accepted_id],
    ),
  ]);

  const excerpts: TopicMarkdownExcerpt[] = commentRes.rows.map((cm) => {
    const floor = Number(cm.floor);
    const page = floorToPage(floor);
    const url = `${canonicalUrl}${page > 1 ? `?page=${page}` : ""}#floor-${floor}`;
    return {
      kind: t.accepted_id && cm.id === t.accepted_id ? "accepted" : "hot",
      floor,
      authorName: cm.display_name,
      excerpt: stripMarkdownToPlainText(cm.body_md).slice(0, 400),
      likes: Number(cm.likes),
      url,
    };
  });

  return formatTopicMarkdownDocument({
    id: t.id,
    title: t.title,
    authorName: t.au_display_name,
    authorUsername: t.au_username,
    categoryName: t.cat_name,
    categorySlug: t.cat_slug,
    tags: tagRes.rows.map((r) => r.name),
    canonicalUrl,
    publishedAtIso: (t.published_at ?? t.created_at).toISOString(),
    updatedAtIso: t.updated_at.toISOString(),
    bodyMd: t.body_md,
    excerpts,
  });
}
