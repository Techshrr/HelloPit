import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import {
  assertVersionMatches,
  normalizePage,
  withPgTransaction,
  writeAdminAudit,
} from "./guard";

// ==================== Categories ====================

export interface AdminCategoryDto {
  id: string;
  version: number;
  slug: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  position: number;
  isQa: boolean;
  status: "active" | "archived" | "hidden";
  topicCount: number;
  announcementCount: number;
}

export async function listAdminCategories(params: {
  actor: AuthActor;
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminCategoryDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE c."status" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "categories" c ${whereSql}`,
      values,
    ),
    pool.query<{
      id: string;
      version: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      color: string;
      position: number;
      is_qa: boolean;
      status: AdminCategoryDto["status"];
      topic_count: string;
      announcement_count: string;
    }>(
      `SELECT
         c."id"::text,
         c."version"::text,
         c."slug",
         c."name",
         c."description",
         c."icon",
         c."color",
         c."position",
         c."is_qa",
         c."status",
         (SELECT COUNT(*)::text FROM "topics" t WHERE t."category_id" = c."id" AND t."status" <> 'deleted') AS topic_count,
         (SELECT COUNT(*)::text FROM "announcements" a WHERE a."category_id" = c."id") AS announcement_count
       FROM "categories" c
       ${whereSql}
       ORDER BY c."position" ASC, c."id" ASC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminCategoryDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    version: Number(r.version),
    slug: r.slug,
    name: r.name,
    description: r.description,
    icon: r.icon,
    color: r.color,
    position: r.position,
    isQa: r.is_qa,
    status: r.status,
    topicCount: Number(r.topic_count),
    announcementCount: Number(r.announcement_count),
  }));

  return { items, page, pageSize, hasMore, total };
}

export async function createAdminCategory(params: {
  actor: AuthActor;
  fields: {
    slug: string;
    name: string;
    description: string;
    icon: string;
    color: string;
    position: number;
    isQa: boolean;
    status: "active" | "archived" | "hidden";
  };
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const dup = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "categories" WHERE "slug" = $1`,
      [params.fields.slug],
    );
    if (dup.rows[0]) {
      throw new AppError("VERSION_CONFLICT", { message: `分类 slug "${params.fields.slug}" 已存在` });
    }

    const res = await client.query<{ id: string; version: string; status: string }>(
      `INSERT INTO "categories" ("slug", "name", "description", "icon", "color", "position", "is_qa", "status")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING "id"::text, "version"::text, "status"`,
      [
        params.fields.slug,
        params.fields.name,
        params.fields.description,
        params.fields.icon,
        params.fields.color,
        params.fields.position,
        params.fields.isQa,
        params.fields.status,
      ],
    );
    const row = res.rows[0]!;
    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "category.create",
      target: `category:${row.id}`,
      maskedDiff: { slug: params.fields.slug, name: params.fields.name, status: params.fields.status },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: row.id, version: Number(row.version), status: row.status };
  });
}

export async function updateAdminCategory(params: {
  actor: AuthActor;
  id: string;
  fields: Partial<{
    slug: string;
    name: string;
    description: string;
    icon: string;
    color: string;
    position: number;
    isQa: boolean;
    status: "active" | "archived" | "hidden";
  }>;
  reason: string;
  expectedVersion?: number | null;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      color: string;
      position: number;
      is_qa: boolean;
      status: string;
      version: string;
    }>(
      `SELECT "id"::text, "slug", "name", "description", "icon", "color", "position", "is_qa", "status", "version"::text
       FROM "categories"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "分类不存在" });
    }
    if (params.expectedVersion !== null && params.expectedVersion !== undefined) {
      assertVersionMatches(Number(existing.version), params.expectedVersion);
    }

    // 非空分类禁直接归档/停用（必须先迁移主题，Q038）
    if (params.fields.status === "archived" && existing.status !== "archived") {
      const cntRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "topics" WHERE "category_id" = $1 AND "status" <> 'deleted'`,
        [existing.id],
      );
      const topicCount = Number(cntRes.rows[0]?.cnt ?? "0");
      if (topicCount > 0) {
        throw new AppError("VERSION_CONFLICT", {
          message: `该分类下仍有 ${topicCount} 篇主题，请先迁移后再归档`,
          details: { topicCount },
        });
      }
    }

    const nextSlug = params.fields.slug ?? existing.slug;
    if (nextSlug !== existing.slug) {
      const dup = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "categories" WHERE "slug" = $1 AND "id" <> $2`,
        [nextSlug, existing.id],
      );
      if (dup.rows[0]) {
        throw new AppError("VERSION_CONFLICT", { message: `分类 slug "${nextSlug}" 已被占用` });
      }
      // 保留旧地址别名重定向能力
      await client.query(
        `INSERT INTO "aliases" ("kind", "slug", "canonical_slug")
         VALUES ('category', $1, $2)
         ON CONFLICT ("kind", "slug") DO UPDATE SET "canonical_slug" = EXCLUDED."canonical_slug", "updated_at" = now()`,
        [existing.slug, nextSlug],
      );
    }

    const upd = await client.query<{ version: string; status: string }>(
      `UPDATE "categories"
       SET "slug" = $2,
           "name" = $3,
           "description" = $4,
           "icon" = $5,
           "color" = $6,
           "position" = $7,
           "is_qa" = $8,
           "status" = $9,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "version"::text, "status"`,
      [
        existing.id,
        nextSlug,
        params.fields.name ?? existing.name,
        params.fields.description ?? existing.description,
        params.fields.icon ?? existing.icon,
        params.fields.color ?? existing.color,
        params.fields.position ?? existing.position,
        params.fields.isQa ?? existing.is_qa,
        params.fields.status ?? existing.status,
      ],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "category.update",
      target: `category:${existing.id}`,
      reason: params.reason,
      maskedDiff: {
        before: { slug: existing.slug, name: existing.name, status: existing.status },
        after: {
          slug: nextSlug,
          name: params.fields.name ?? existing.name,
          status: params.fields.status ?? existing.status,
        },
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: existing.id, version: Number(row.version), status: row.status };
  });
}

/**
 * 分类迁移（POST /api/admin/categories/move）：
 * - 按 ID 升序锁定源与目标分类防止死锁
 * - preview=true 仅返回影响统计不写库
 * - preview=false 原子迁移全部主题与公告并写审计，保留源别名
 */
export async function moveAdminCategory(params: {
  actor: AuthActor;
  sourceId: string;
  targetId: string;
  preview: boolean;
  reason: string;
  requestId: string;
}): Promise<{
  preview: boolean;
  sourceId: string;
  targetId: string;
  affectedTopics: number;
  affectedAnnouncements: number;
  affectedCases: number;
  status: string;
}> {
  await assertAuthorized(params.actor, "site:settings");

  if (params.sourceId === params.targetId) {
    throw new AppError("VALIDATION_ERROR", { message: "源分类与目标分类不能相同" });
  }

  return withPgTransaction(async (client) => {
    const orderedIds = [params.sourceId, params.targetId].sort((a, b) =>
      BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
    );
    const lockRes = await client.query<{ id: string; slug: string; status: string }>(
      `SELECT "id"::text, "slug", "status"
       FROM "categories"
       WHERE "id" = ANY($1::bigint[])
       ORDER BY "id" ASC
       FOR UPDATE`,
      [orderedIds],
    );
    const source = lockRes.rows.find((r) => r.id === params.sourceId);
    const target = lockRes.rows.find((r) => r.id === params.targetId);
    if (!source || !target) {
      throw new AppError("NOT_FOUND", { message: "源分类或目标分类不存在" });
    }
    if (target.status !== "active") {
      throw new AppError("VALIDATION_ERROR", { message: "目标分类必须处于启用状态" });
    }

    const tCnt = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "topics" WHERE "category_id" = $1`, [source.id]);
    const aCnt = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "announcements" WHERE "category_id" = $1`, [source.id]);
    const cCnt = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "cases" WHERE "category_id" = $1 AND "status" IN ('open', 'claimed')`, [source.id]);
    const affectedTopics = Number(tCnt.rows[0]?.cnt ?? "0");
    const affectedAnnouncements = Number(aCnt.rows[0]?.cnt ?? "0");
    const affectedCases = Number(cCnt.rows[0]?.cnt ?? "0");

    if (params.preview) {
      return {
        preview: true,
        sourceId: source.id,
        targetId: target.id,
        affectedTopics,
        affectedAnnouncements,
        affectedCases,
        status: "preview",
      };
    }

    await client.query(
      `UPDATE "topics" SET "category_id" = $2, "updated_at" = now() WHERE "category_id" = $1`,
      [source.id, target.id],
    );
    await client.query(
      `UPDATE "announcements" SET "category_id" = $2, "updated_at" = now() WHERE "category_id" = $1`,
      [source.id, target.id],
    );
    await client.query(
      `UPDATE "cases" SET "category_id" = $2, "updated_at" = now() WHERE "category_id" = $1 AND "status" IN ('open', 'claimed')`,
      [source.id, target.id],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "category.move",
      target: `category:${source.id}->${target.id}`,
      reason: params.reason,
      maskedDiff: {
        sourceSlug: source.slug,
        targetSlug: target.slug,
        affectedTopics,
        affectedAnnouncements,
        affectedCases,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      preview: false,
      sourceId: source.id,
      targetId: target.id,
      affectedTopics,
      affectedAnnouncements,
      affectedCases,
      status: "moved",
    };
  });
}

// ==================== Tags ====================

export interface AdminTagDto {
  id: string;
  version: number;
  slug: string;
  name: string;
  usage: number;
  status: "active" | "archived" | "hidden";
  aliases: string[];
}

export async function listAdminTags(params: {
  actor: AuthActor;
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminTagDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE t."status" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "tags" t ${whereSql}`, values),
    pool.query<{
      id: string;
      version: string;
      slug: string;
      name: string;
      usage: number;
      status: AdminTagDto["status"];
      aliases: string[] | null;
    }>(
      `SELECT
         t."id"::text,
         t."version"::text,
         t."slug",
         t."name",
         t."usage",
         t."status",
         COALESCE(
           (SELECT ARRAY_AGG(a."slug" ORDER BY a."slug")
            FROM "aliases" a
            WHERE a."kind" = 'tag' AND a."canonical_slug" = t."slug"),
           ARRAY[]::text[]
         ) AS aliases
       FROM "tags" t
       ${whereSql}
       ORDER BY t."usage" DESC, t."id" ASC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminTagDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    version: Number(r.version),
    slug: r.slug,
    name: r.name,
    usage: r.usage,
    status: r.status,
    aliases: r.aliases ?? [],
  }));

  return { items, page, pageSize, hasMore, total };
}

export async function createAdminTag(params: {
  actor: AuthActor;
  fields: {
    slug: string;
    name: string;
    aliases?: string[];
    status: "active" | "archived" | "hidden";
  };
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const dup = await client.query<{ id: string }>(`SELECT "id"::text FROM "tags" WHERE "slug" = $1`, [params.fields.slug]);
    if (dup.rows[0]) {
      throw new AppError("VERSION_CONFLICT", { message: `标签 slug "${params.fields.slug}" 已存在` });
    }

    const res = await client.query<{ id: string; version: string; status: string }>(
      `INSERT INTO "tags" ("slug", "name", "usage", "status") VALUES ($1, $2, 0, $3) RETURNING "id"::text, "version"::text, "status"`,
      [params.fields.slug, params.fields.name, params.fields.status],
    );
    const row = res.rows[0]!;

    if (params.fields.aliases && params.fields.aliases.length > 0) {
      for (const alias of new Set(params.fields.aliases)) {
        if (alias === params.fields.slug) continue;
        await client.query(
          `INSERT INTO "aliases" ("kind", "slug", "canonical_slug")
           VALUES ('tag', $1, $2)
           ON CONFLICT ("kind", "slug") DO NOTHING`,
          [alias, params.fields.slug],
        );
      }
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "tag.create",
      target: `tag:${row.id}`,
      maskedDiff: { slug: params.fields.slug, name: params.fields.name, status: params.fields.status },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: row.id, version: Number(row.version), status: row.status };
  });
}

export async function updateAdminTag(params: {
  actor: AuthActor;
  id: string;
  fields: Partial<{
    slug: string;
    name: string;
    aliases: string[];
    status: "active" | "archived" | "hidden";
  }>;
  reason: string;
  expectedVersion?: number | null;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      slug: string;
      name: string;
      status: string;
      version: string;
    }>(
      `SELECT "id"::text, "slug", "name", "status", "version"::text FROM "tags" WHERE "id" = $1 FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "标签不存在" });
    }
    if (params.expectedVersion !== null && params.expectedVersion !== undefined) {
      assertVersionMatches(Number(existing.version), params.expectedVersion);
    }

    const nextSlug = params.fields.slug ?? existing.slug;
    if (nextSlug !== existing.slug) {
      const dup = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "tags" WHERE "slug" = $1 AND "id" <> $2`,
        [nextSlug, existing.id],
      );
      if (dup.rows[0]) {
        throw new AppError("VERSION_CONFLICT", { message: `标签 slug "${nextSlug}" 已被占用` });
      }
      await client.query(
        `UPDATE "aliases" SET "canonical_slug" = $2, "updated_at" = now() WHERE "kind" = 'tag' AND "canonical_slug" = $1`,
        [existing.slug, nextSlug],
      );
      await client.query(
        `DELETE FROM "aliases" WHERE "kind" = 'tag' AND "slug" = $1`,
        [nextSlug],
      );
      await client.query(
        `INSERT INTO "aliases" ("kind", "slug", "canonical_slug")
         VALUES ('tag', $1, $2)
         ON CONFLICT ("kind", "slug") DO UPDATE SET "canonical_slug" = EXCLUDED."canonical_slug", "updated_at" = now()`,
        [existing.slug, nextSlug],
      );
    }

    if (params.fields.aliases !== undefined) {
      await client.query(`DELETE FROM "aliases" WHERE "kind" = 'tag' AND "canonical_slug" = $1 AND "slug" <> $2`, [nextSlug, existing.slug]);
      for (const alias of new Set(params.fields.aliases)) {
        if (alias === nextSlug) continue;
        await client.query(
          `INSERT INTO "aliases" ("kind", "slug", "canonical_slug")
           VALUES ('tag', $1, $2)
           ON CONFLICT ("kind", "slug") DO UPDATE SET "canonical_slug" = EXCLUDED."canonical_slug", "updated_at" = now()`,
          [alias, nextSlug],
        );
      }
    }

    const upd = await client.query<{ version: string; status: string }>(
      `UPDATE "tags"
       SET "slug" = $2,
           "name" = $3,
           "status" = $4,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "version"::text, "status"`,
      [existing.id, nextSlug, params.fields.name ?? existing.name, params.fields.status ?? existing.status],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "tag.update",
      target: `tag:${existing.id}`,
      reason: params.reason,
      maskedDiff: {
        before: { slug: existing.slug, name: existing.name, status: existing.status },
        after: { slug: nextSlug, name: params.fields.name ?? existing.name, status: params.fields.status ?? existing.status },
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: existing.id, version: Number(row.version), status: row.status };
  });
}

/**
 * 标签合并（POST /api/admin/tags/merge）：
 * - 按 ID 升序锁定两个标签防死锁
 * - 校验别名链防止环状引用
 * - preview=true 仅计算迁移/去重统计不修改数据
 * - preview=false 原子迁移 topic_tags（去重）、迁移别名并重算 usage，源标签置 archived
 */
export async function mergeAdminTags(params: {
  actor: AuthActor;
  sourceId: string;
  targetId: string;
  preview: boolean;
  reason: string;
  requestId: string;
}): Promise<{
  preview: boolean;
  sourceId: string;
  targetId: string;
  affectedTopics: number;
  deduplicatedTopics: number;
  projectedTargetUsage: number;
  aliasesToMove: string[];
  status: string;
}> {
  await assertAuthorized(params.actor, "site:settings");

  if (params.sourceId === params.targetId) {
    throw new AppError("VALIDATION_ERROR", { message: "不能将标签合并到其自身" });
  }

  return withPgTransaction(async (client) => {
    const orderedIds = [params.sourceId, params.targetId].sort((a, b) =>
      BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
    );
    const lockRes = await client.query<{ id: string; slug: string; name: string; status: string }>(
      `SELECT "id"::text, "slug", "name", "status"
       FROM "tags"
       WHERE "id" = ANY($1::bigint[])
       ORDER BY "id" ASC
       FOR UPDATE`,
      [orderedIds],
    );
    const source = lockRes.rows.find((r) => r.id === params.sourceId);
    const target = lockRes.rows.find((r) => r.id === params.targetId);
    if (!source || !target) {
      throw new AppError("NOT_FOUND", { message: "源标签或目标标签不存在" });
    }

    // 查别名环：若 target.slug 的别名最终指向 source.slug，则合并会成环
    const aliasRes = await client.query<{ slug: string; canonical_slug: string }>(
      `SELECT "slug", "canonical_slug" FROM "aliases" WHERE "kind" = 'tag'`,
    );
    const aliasMap = new Map<string, string>();
    for (const a of aliasRes.rows) {
      aliasMap.set(a.slug, a.canonical_slug);
    }
    const visited = new Set<string>([source.slug]);
    let cursor: string | undefined = target.slug;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new AppError("VERSION_CONFLICT", {
          message: "检测到标签别名环状引用，无法合并",
        });
      }
      visited.add(cursor);
      cursor = aliasMap.get(cursor);
    }

    const srcCountRes = await client.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "topic_tags" WHERE "tag_id" = $1`, [source.id]);
    const overlapCountRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM "topic_tags" s
       INNER JOIN "topic_tags" t ON t."topic_id" = s."topic_id"
       WHERE s."tag_id" = $1 AND t."tag_id" = $2`,
      [source.id, target.id],
    );
    const totalUnionRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT "topic_id")::text AS cnt
       FROM "topic_tags"
       WHERE "tag_id" IN ($1, $2)`,
      [source.id, target.id],
    );
    const srcAliasesRes = await client.query<{ slug: string }>(
      `SELECT "slug" FROM "aliases" WHERE "kind" = 'tag' AND "canonical_slug" = $1`,
      [source.slug],
    );

    const affectedTopics = Number(srcCountRes.rows[0]?.cnt ?? "0");
    const deduplicatedTopics = Number(overlapCountRes.rows[0]?.cnt ?? "0");
    const projectedTargetUsage = Number(totalUnionRes.rows[0]?.cnt ?? "0");
    const aliasesToMove = Array.from(new Set([source.slug, ...srcAliasesRes.rows.map((r) => r.slug)])).filter(
      (s) => s !== target.slug,
    );

    if (params.preview) {
      return {
        preview: true,
        sourceId: source.id,
        targetId: target.id,
        affectedTopics,
        deduplicatedTopics,
        projectedTargetUsage,
        aliasesToMove,
        status: "preview",
      };
    }

    // 先删除已在目标标签上的重复关联，再将剩余关联迁移至目标标签
    await client.query(
      `DELETE FROM "topic_tags" s
       USING "topic_tags" t
       WHERE s."topic_id" = t."topic_id"
         AND s."tag_id" = $1
         AND t."tag_id" = $2`,
      [source.id, target.id],
    );
    await client.query(
      `UPDATE "topic_tags" SET "tag_id" = $2, "updated_at" = now() WHERE "tag_id" = $1`,
      [source.id, target.id],
    );

    // 迁移旧别名并写入源 slug -> 目标 slug 别名（保留旧址可用）
    await client.query(
      `UPDATE "aliases" SET "canonical_slug" = $2, "updated_at" = now()
       WHERE "kind" = 'tag' AND "canonical_slug" = $1`,
      [source.slug, target.slug],
    );
    await client.query(
      `DELETE FROM "aliases" WHERE "kind" = 'tag' AND "slug" = $1`,
      [target.slug],
    );
    await client.query(
      `INSERT INTO "aliases" ("kind", "slug", "canonical_slug")
       VALUES ('tag', $1, $2)
       ON CONFLICT ("kind", "slug") DO UPDATE SET "canonical_slug" = EXCLUDED."canonical_slug", "updated_at" = now()`,
      [source.slug, target.slug],
    );

    // 重算 usage 并将源标签归档
    const actualUsageRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM "topic_tags" WHERE "tag_id" = $1`,
      [target.id],
    );
    const actualUsage = Number(actualUsageRes.rows[0]?.cnt ?? "0");

    await client.query(
      `UPDATE "tags" SET "usage" = $2, "version" = "version" + 1, "updated_at" = now() WHERE "id" = $1`,
      [target.id, actualUsage],
    );
    await client.query(
      `UPDATE "tags" SET "usage" = 0, "status" = 'archived', "version" = "version" + 1, "updated_at" = now() WHERE "id" = $1`,
      [source.id],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "tag.merge",
      target: `tag:${source.id}->${target.id}`,
      reason: params.reason,
      maskedDiff: {
        sourceSlug: source.slug,
        targetSlug: target.slug,
        affectedTopics,
        deduplicatedTopics,
        actualUsage,
        aliasesMoved: aliasesToMove.length,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      preview: false,
      sourceId: source.id,
      targetId: target.id,
      affectedTopics,
      deduplicatedTopics,
      projectedTargetUsage: actualUsage,
      aliasesToMove,
      status: "merged",
    };
  });
}

// ==================== Badges ====================

export interface AdminBadgeDto {
  id: string;
  version: number;
  slug: string;
  name: string;
  icon: string;
  color: string;
  priority: number;
  system: boolean;
  holderCount: number;
}

export async function listAdminBadges(params: {
  actor: AuthActor;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminBadgeDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "badges"`),
    pool.query<{
      id: string;
      version: string;
      slug: string;
      name: string;
      icon: string;
      color: string;
      priority: number;
      system: boolean;
      holder_count: string;
    }>(
      `SELECT
         b."id"::text,
         b."version"::text,
         b."slug",
         b."name",
         b."icon",
         b."color",
         b."priority",
         b."system",
         (SELECT COUNT(*)::text FROM "user_badges" ub WHERE ub."badge_id" = b."id" AND ub."revoked_at" IS NULL) AS holder_count
       FROM "badges" b
       ORDER BY b."system" DESC, b."priority" DESC, b."id" ASC
       LIMIT $1 OFFSET $2`,
      [pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminBadgeDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    version: Number(r.version),
    slug: r.slug,
    name: r.name,
    icon: r.icon,
    color: r.color,
    priority: r.priority,
    system: r.system,
    holderCount: Number(r.holder_count),
  }));

  return { items, page, pageSize, hasMore, total };
}

export async function createAdminBadge(params: {
  actor: AuthActor;
  fields: {
    slug: string;
    name: string;
    icon: string;
    color: string;
    priority: number;
  };
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  if (params.fields.slug === "admin" || params.fields.slug === "moderator" || params.fields.slug === "owner") {
    throw new AppError("FORBIDDEN", { message: "禁止创建保留的系统角色徽章标识" });
  }

  return withPgTransaction(async (client) => {
    const dup = await client.query<{ id: string }>(`SELECT "id"::text FROM "badges" WHERE "slug" = $1`, [params.fields.slug]);
    if (dup.rows[0]) {
      throw new AppError("VERSION_CONFLICT", { message: `徽章 slug "${params.fields.slug}" 已存在` });
    }

    const res = await client.query<{ id: string; version: string }>(
      `INSERT INTO "badges" ("slug", "name", "icon", "color", "priority", "system")
       VALUES ($1, $2, $3, $4, $5, false)
       RETURNING "id"::text, "version"::text`,
      [params.fields.slug, params.fields.name, params.fields.icon, params.fields.color, params.fields.priority],
    );
    const row = res.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "badge.create",
      target: `badge:${row.id}`,
      maskedDiff: { slug: params.fields.slug, name: params.fields.name, system: false },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: row.id, version: Number(row.version), status: "active" };
  });
}

export async function updateAdminBadge(params: {
  actor: AuthActor;
  id: string;
  fields: Partial<{
    slug: string;
    name: string;
    icon: string;
    color: string;
    priority: number;
  }>;
  reason: string;
  expectedVersion?: number | null;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      slug: string;
      name: string;
      icon: string;
      color: string;
      priority: number;
      system: boolean;
      version: string;
    }>(
      `SELECT "id"::text, "slug", "name", "icon", "color", "priority", "system", "version"::text
       FROM "badges"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "徽章不存在" });
    }
    if (params.expectedVersion !== null && params.expectedVersion !== undefined) {
      assertVersionMatches(Number(existing.version), params.expectedVersion);
    }
    if (existing.system) {
      throw new AppError("FORBIDDEN", { message: "禁止修改系统内置角色徽章" });
    }

    const nextSlug = params.fields.slug ?? existing.slug;
    if (nextSlug !== existing.slug) {
      if (nextSlug === "admin" || nextSlug === "moderator" || nextSlug === "owner") {
        throw new AppError("FORBIDDEN", { message: "禁止使用保留的系统角色徽章标识" });
      }
      const dup = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "badges" WHERE "slug" = $1 AND "id" <> $2`,
        [nextSlug, existing.id],
      );
      if (dup.rows[0]) {
        throw new AppError("VERSION_CONFLICT", { message: `徽章 slug "${nextSlug}" 已被占用` });
      }
    }

    const upd = await client.query<{ version: string }>(
      `UPDATE "badges"
       SET "slug" = $2,
           "name" = $3,
           "icon" = $4,
           "color" = $5,
           "priority" = $6,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "version"::text`,
      [
        existing.id,
        nextSlug,
        params.fields.name ?? existing.name,
        params.fields.icon ?? existing.icon,
        params.fields.color ?? existing.color,
        params.fields.priority ?? existing.priority,
      ],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "badge.update",
      target: `badge:${existing.id}`,
      reason: params.reason,
      maskedDiff: {
        before: { slug: existing.slug, name: existing.name },
        after: { slug: nextSlug, name: params.fields.name ?? existing.name },
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: existing.id, version: Number(row.version), status: "active" };
  });
}

// ==================== Announcements ====================

export interface AdminAnnouncementDto {
  id: string;
  version: number;
  title: string;
  body: string;
  startsAt: string;
  endsAt: string;
  categoryId: string | null;
  status: "draft" | "published" | "withdrawn";
  isActiveNow: boolean;
}

export async function listAdminAnnouncements(params: {
  actor: AuthActor;
  status?: string;
  page?: number;
  pageSize?: number;
  now?: Date;
}): Promise<{
  items: AdminAnnouncementDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const now = params.now ?? new Date();
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE "status" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "announcements" ${whereSql}`, values),
    pool.query<{
      id: string;
      version: string;
      title: string;
      body_md: string;
      starts_at: Date;
      ends_at: Date;
      category_id: string | null;
      status: AdminAnnouncementDto["status"];
    }>(
      `SELECT
         "id"::text,
         "version"::text,
         "title",
         "body_md",
         "starts_at",
         "ends_at",
         "category_id"::text,
         "status"
       FROM "announcements"
       ${whereSql}
       ORDER BY "starts_at" DESC, "id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminAnnouncementDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    version: Number(r.version),
    title: r.title,
    body: r.body_md,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    categoryId: r.category_id,
    status: r.status,
    isActiveNow:
      r.status === "published" &&
      r.starts_at.getTime() <= now.getTime() &&
      r.ends_at.getTime() > now.getTime(),
  }));

  return { items, page, pageSize, hasMore, total };
}

/** 查询当前有效前台公告（到期自动不展示）。 */
export async function listActiveAnnouncements(params: {
  categoryId?: string | null;
  now?: Date;
} = {}): Promise<AdminAnnouncementDto[]> {
  const now = params.now ?? new Date();
  const pool = getAppPool();
  const rowsRes = await pool.query<{
    id: string;
    version: string;
    title: string;
    body_md: string;
    starts_at: Date;
    ends_at: Date;
    category_id: string | null;
    status: AdminAnnouncementDto["status"];
  }>(
    `SELECT
       "id"::text,
       "version"::text,
       "title",
       "body_md",
       "starts_at",
       "ends_at",
       "category_id"::text,
       "status"
     FROM "announcements"
     WHERE "status" = 'published'
       AND "starts_at" <= $1
       AND "ends_at" > $1
       AND ("category_id" IS NULL OR "category_id" = $2)
     ORDER BY "starts_at" DESC, "id" DESC`,
    [now, params.categoryId ?? null],
  );
  return rowsRes.rows.map((r) => ({
    id: r.id,
    version: Number(r.version),
    title: r.title,
    body: r.body_md,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    categoryId: r.category_id,
    status: r.status,
    isActiveNow: true,
  }));
}

export async function createAdminAnnouncement(params: {
  actor: AuthActor;
  fields: {
    title: string;
    body: string;
    startsAt: string;
    endsAt: string;
    categoryId?: string | null;
    status: "draft" | "published" | "withdrawn";
  };
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");
  const startsAt = new Date(params.fields.startsAt);
  const endsAt = new Date(params.fields.endsAt);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
    throw new AppError("VALIDATION_ERROR", { message: "公告结束时间必须晚于开始时间" });
  }

  return withPgTransaction(async (client) => {
    if (params.fields.categoryId) {
      const cat = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "categories" WHERE "id" = $1`,
        [params.fields.categoryId],
      );
      if (!cat.rows[0]) {
        throw new AppError("NOT_FOUND", { message: "指定分类不存在" });
      }
    }

    const res = await client.query<{ id: string; version: string; status: string }>(
      `INSERT INTO "announcements" ("title", "body_md", "starts_at", "ends_at", "category_id", "status")
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING "id"::text, "version"::text, "status"`,
      [
        params.fields.title,
        params.fields.body,
        startsAt,
        endsAt,
        params.fields.categoryId ?? null,
        params.fields.status,
      ],
    );
    const row = res.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "announcement.create",
      target: `announcement:${row.id}`,
      maskedDiff: {
        title: params.fields.title,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        status: params.fields.status,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: row.id, version: Number(row.version), status: row.status };
  });
}

export async function updateAdminAnnouncement(params: {
  actor: AuthActor;
  id: string;
  fields: Partial<{
    title: string;
    body: string;
    startsAt: string;
    endsAt: string;
    categoryId: string | null;
    status: "draft" | "published" | "withdrawn";
  }>;
  reason: string;
  expectedVersion?: number | null;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      title: string;
      body_md: string;
      starts_at: Date;
      ends_at: Date;
      category_id: string | null;
      status: string;
      version: string;
    }>(
      `SELECT "id"::text, "title", "body_md", "starts_at", "ends_at", "category_id"::text, "status", "version"::text
       FROM "announcements"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "公告不存在" });
    }
    if (params.expectedVersion !== null && params.expectedVersion !== undefined) {
      assertVersionMatches(Number(existing.version), params.expectedVersion);
    }

    const startsAt = params.fields.startsAt ? new Date(params.fields.startsAt) : existing.starts_at;
    const endsAt = params.fields.endsAt ? new Date(params.fields.endsAt) : existing.ends_at;
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
      throw new AppError("VALIDATION_ERROR", { message: "公告结束时间必须晚于开始时间" });
    }

    const nextCategoryId =
      params.fields.categoryId !== undefined ? params.fields.categoryId : existing.category_id;
    if (nextCategoryId) {
      const cat = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "categories" WHERE "id" = $1`,
        [nextCategoryId],
      );
      if (!cat.rows[0]) {
        throw new AppError("NOT_FOUND", { message: "指定分类不存在" });
      }
    }

    const upd = await client.query<{ version: string; status: string }>(
      `UPDATE "announcements"
       SET "title" = $2,
           "body_md" = $3,
           "starts_at" = $4,
           "ends_at" = $5,
           "category_id" = $6,
           "status" = $7,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "version"::text, "status"`,
      [
        existing.id,
        params.fields.title ?? existing.title,
        params.fields.body ?? existing.body_md,
        startsAt,
        endsAt,
        nextCategoryId,
        params.fields.status ?? existing.status,
      ],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "announcement.update",
      target: `announcement:${existing.id}`,
      reason: params.reason,
      maskedDiff: {
        before: { status: existing.status, endsAt: existing.ends_at.toISOString() },
        after: { status: row.status, endsAt: endsAt.toISOString() },
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: existing.id, version: Number(row.version), status: row.status };
  });
}
