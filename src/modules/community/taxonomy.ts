import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "@/modules/identity/session";

export interface CategoryDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  position: number;
  isQa: boolean;
}

export interface TagDto {
  id: string;
  slug: string;
  name: string;
  usage: number;
}

/**
 * 规范化标签名称：NFKC + trim + 小写 + 折叠连续空白。
 */
export function normalizeTagLabel(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * 转义 PostgreSQL ILIKE 通配符（% _ \），避免参数化模糊匹配被通配注入。
 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function listActiveCategories(
  client?: DbQueryable,
): Promise<{
  items: CategoryDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  const db = client ?? getAppPool();
  const res = await db.query<{
    id: string;
    slug: string;
    name: string;
    description: string;
    icon: string;
    color: string;
    position: number;
    is_qa: boolean;
  }>(
    `SELECT "id"::text, "slug", "name", "description", "icon", "color", "position", "is_qa"
     FROM "categories"
     WHERE "status" = 'active'
     ORDER BY "position" ASC, "id" ASC`,
  );

  const items: CategoryDto[] = res.rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    icon: r.icon,
    color: r.color,
    position: r.position,
    isQa: r.is_qa,
  }));

  return {
    items,
    page: 1,
    pageSize: Math.max(1, Math.min(100, items.length || 35)),
    hasMore: false,
    total: items.length,
  };
}

/**
 * 标签联想：NFKC + trim + 小写归一后，结合 aliases(kind='tag') 归一并去重返回启用标签。
 */
export async function suggestTags(
  rawQuery: string,
  client?: DbQueryable,
): Promise<{
  items: TagDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  const normalized = normalizeTagLabel(rawQuery);
  if (!normalized || normalized.length > 40) {
    throw new AppError("VALIDATION_ERROR", {
      message: "标签搜索词长度须在 1–40 个字符之间",
    });
  }

  const db = client ?? getAppPool();
  const pattern = `%${escapeLikePattern(normalized)}%`;

  // 同时匹配 tag 自身 slug/name 以及 aliases 别名映射到的 canonical_slug（用 EXISTS 避免重复行）
  const res = await db.query<{
    id: string;
    slug: string;
    name: string;
    usage: number;
    exact_match: boolean;
  }>(
    `SELECT
       t."id"::text,
       t."slug",
       t."name",
       t."usage",
       (lower(t."slug") = $1 OR lower(t."name") = $1) AS exact_match
     FROM "tags" t
     WHERE t."status" = 'active'
       AND (
         lower(t."slug") LIKE $2 ESCAPE '\\'
         OR lower(t."name") LIKE $2 ESCAPE '\\'
         OR EXISTS (
           SELECT 1 FROM "aliases" a
           WHERE a."kind" = 'tag'
             AND a."canonical_slug" = t."slug"
             AND (lower(a."slug") = $1 OR lower(a."slug") LIKE $2 ESCAPE '\\')
         )
       )
     ORDER BY exact_match DESC, t."usage" DESC, t."id" ASC
     LIMIT 20`,
    [normalized, pattern],
  );

  // 二次按 id 与 canonical slug 去重
  const seen = new Set<string>();
  const items: TagDto[] = [];
  for (const r of res.rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    items.push({
      id: r.id,
      slug: r.slug,
      name: r.name,
      usage: r.usage,
    });
  }

  return {
    items,
    page: 1,
    pageSize: 20,
    hasMore: false,
    total: items.length,
  };
}

/**
 * 提议新标签：NFKC/trim/小写归一后写入 tag_suggestions，若已存在相同启用标签或别名则幂等返回 ok。
 */
export async function proposeTag(params: {
  userId: string;
  label: string;
  client?: DbQueryable;
}): Promise<{ ok: boolean }> {
  const normalized = normalizeTagLabel(params.label);
  const codePointLen = [...normalized].length;
  if (codePointLen < 1 || codePointLen > 40) {
    throw new AppError("VALIDATION_ERROR", {
      message: "提议标签长度须为 1–40 个字符",
    });
  }

  const db = params.client ?? getAppPool();

  // 检查是否已命中已有启用标签或别名
  const existingTag = await db.query<{ id: string }>(
    `SELECT t."id"::text
     FROM "tags" t
     WHERE t."status" = 'active'
       AND (
         lower(t."name") = $1
         OR lower(t."slug") = $1
         OR EXISTS (
           SELECT 1 FROM "aliases" a
           WHERE a."kind" = 'tag'
             AND a."canonical_slug" = t."slug"
             AND lower(a."slug") = $1
         )
       )
     LIMIT 1`,
    [normalized],
  );
  if (existingTag.rows[0]) {
    return { ok: true };
  }

  // 若本人已提议过同名 pending 标签，不重复堆积
  const existingSuggestion = await db.query<{ id: string }>(
    `SELECT "id"::text
     FROM "tag_suggestions"
     WHERE "user_id" = $1 AND lower("label") = $2 AND "status" = 'pending'
     LIMIT 1`,
    [params.userId, normalized],
  );
  if (existingSuggestion.rows[0]) {
    return { ok: true };
  }

  await db.query(
    `INSERT INTO "tag_suggestions" ("user_id", "label", "status")
     VALUES ($1, $2, 'pending')`,
    [params.userId, normalized],
  );
  return { ok: true };
}
