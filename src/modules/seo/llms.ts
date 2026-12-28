import type { Pool } from "pg";

/**
 * `/llms.txt` 生成器（docs/09）：
 * - 动态站名与简介
 * - 公开分类清单
 * - 近期精华公开链接
 * - Markdown 镜像、RSS 与引用规范
 */
export async function generateLlmsTxt(params: {
  pool: Pool;
  origin: string;
  siteName: string;
  siteDescription: string;
  sitePublic: boolean;
  markdownEnabled: boolean;
  feedEnabled: boolean;
}): Promise<string> {
  const origin = params.origin.replace(/\/+$/, "");

  if (!params.sitePublic) {
    return [
      `# ${params.siteName}`,
      "",
      "> 当前站点处于非公开访问状态，不提供公开索引或摘录。",
      "",
    ].join("\n");
  }

  const [catRes, featuredRes] = await Promise.all([
    params.pool.query<{ slug: string; name: string; description: string }>(
      `SELECT "slug", "name", "description"
       FROM "categories"
       WHERE "status" = 'active'
       ORDER BY "position" ASC, "id" ASC
       LIMIT 50`,
    ),
    params.pool.query<{ id: string; title: string }>(
      `SELECT t."id"::text, t."title"
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."status" IN ('published', 'locked')
         AND c."status" = 'active'
         AND t."featured" = true
       ORDER BY t."updated_at" DESC, t."id" DESC
       LIMIT 20`,
    ),
  ]);

  const lines: string[] = [
    `# ${params.siteName}`,
    "",
    `> ${params.siteDescription}`,
    "",
    "## 公开分类",
  ];

  if (catRes.rows.length === 0) {
    lines.push("- 暂无公开分类");
  } else {
    for (const c of catRes.rows) {
      const desc = c.description.replace(/[\r\n]+/g, " ").trim();
      lines.push(
        `- [${c.name}](${origin}/c/${encodeURIComponent(c.slug)}): ${desc}`,
      );
    }
  }

  lines.push("", "## 精华主题");
  if (featuredRes.rows.length === 0) {
    lines.push("- 暂无精华主题");
  } else {
    for (const t of featuredRes.rows) {
      const title = t.title.replace(/[\r\n]+/g, " ").trim();
      lines.push(`- [${title}](${origin}/t/${encodeURIComponent(t.id)})`);
    }
  }

  lines.push("", "## 机器可读入口");
  lines.push(`- Sitemap 索引: ${origin}/sitemap.xml`);
  if (params.feedEnabled) {
    lines.push(`- RSS 订阅（近 20 条公开新主题）: ${origin}/feed.xml`);
  }
  if (params.markdownEnabled) {
    lines.push(
      `- 主题 Markdown 镜像: ${origin}/t/{id}.md 或在请求头设置 Accept: text/markdown`,
    );
  }

  lines.push(
    "",
    "## 引用规范",
    `- 引用内容时请保留原文规范链接（${origin}/t/{id}）与作者署名。`,
    "- 禁止绕过访问控制抓取隐藏、待审或私有资源；已撤下/隐藏内容不得缓存或继续引用。",
    "- 外部链接统一经确认页跳转，不代表本站立场。",
    "",
  );

  return lines.join("\n");
}
