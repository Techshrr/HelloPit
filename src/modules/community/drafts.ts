import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { DraftContent } from "@/contracts/forum";
import type { DbQueryable } from "@/modules/identity/session";

export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 日过期
export const DRAFTS_PAGE_SIZE = 20;

export interface DraftRecord {
  id: string;
  context: string;
  version: number;
  content: DraftContent;
  expiresAt: string;
  updatedAt: string;
}

/**
 * 列出当前登录用户的未过期草稿（严格按 user_id 隔离）。
 */
export async function listMyDrafts(params: {
  userId: string;
  page?: number;
  now?: Date;
  client?: DbQueryable;
}) {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const offset = (page - 1) * DRAFTS_PAGE_SIZE;
  const now = params.now ?? new Date();
  const db = params.client ?? getAppPool();

  const [countRes, rowsRes] = await Promise.all([
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM "drafts"
       WHERE "user_id" = $1 AND "expires_at" > $2`,
      [params.userId, now],
    ),
    db.query<{
      id: string;
      context: string;
      version: string;
      payload: unknown;
      expires_at: Date;
      updated_at: Date;
    }>(
      `SELECT "id"::text, "context", "version"::text, "payload", "expires_at", "updated_at"
       FROM "drafts"
       WHERE "user_id" = $1 AND "expires_at" > $2
       ORDER BY "updated_at" DESC, "id" DESC
       LIMIT $3 OFFSET $4`,
      [params.userId, now, DRAFTS_PAGE_SIZE, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.count ?? 0);
  const items = rowsRes.rows.map((r) => {
    const payload = (r.payload && typeof r.payload === "object" ? r.payload : {}) as Record<string, unknown>;
    return {
      id: r.id,
      version: Number(r.version),
      status: "saved",
      fields: {
        context: r.context,
        title: typeof payload.title === "string" ? payload.title : null,
        body: typeof payload.body === "string" ? payload.body : "",
        categoryId: typeof payload.categoryId === "string" ? payload.categoryId : null,
        tagIds: Array.isArray(payload.tagIds) ? payload.tagIds.filter((x): x is string => typeof x === "string") : [],
        assetIds: Array.isArray(payload.assetIds) ? payload.assetIds.filter((x): x is string => typeof x === "string") : [],
        aiAssisted: typeof payload.aiAssisted === "boolean" ? payload.aiAssisted : false,
        publishMode:
          payload.publishMode === "work" || payload.publishMode === "discussion"
            ? payload.publishMode
            : undefined,
        workDraft:
          payload.workDraft && typeof payload.workDraft === "object" && !Array.isArray(payload.workDraft)
            ? (payload.workDraft as DraftContent["workDraft"])
            : payload.workDraft === null
              ? null
              : undefined,
        expiresAt: r.expires_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
      },
    };
  });

  return {
    items,
    page,
    pageSize: DRAFTS_PAGE_SIZE,
    hasMore: offset + items.length < total,
    total,
  };
}

/**
 * 创建或保存草稿（按 user_id + context 隔离，baseVersion=0 为新增，冲突返回 409 VERSION_CONFLICT 并附双方版本）。
 */
export async function saveDraft(params: {
  userId: string;
  context: string;
  content: DraftContent;
  now?: Date;
}): Promise<{ id: string; version: number; status: "saved" }> {
  const now = params.now ?? new Date();
  const expiresAt = new Date(now.getTime() + DRAFT_TTL_MS);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const existingRes = await client.query<{
      id: string;
      version: string;
      payload: unknown;
      expires_at: Date;
    }>(
      `SELECT "id"::text, "version"::text, "payload", "expires_at"
       FROM "drafts"
       WHERE "user_id" = $1 AND "context" = $2
       FOR UPDATE`,
      [params.userId, params.context],
    );

    const existing = existingRes.rows[0];
    const baseVersion = params.content.baseVersion;

    const storedPayload = {
      ...(params.content.title !== undefined ? { title: params.content.title } : {}),
      ...(params.content.body !== undefined ? { body: params.content.body } : {}),
      ...(params.content.categoryId !== undefined ? { categoryId: params.content.categoryId } : {}),
      ...(params.content.tagIds !== undefined ? { tagIds: [...new Set(params.content.tagIds)] } : {}),
      ...(params.content.assetIds !== undefined ? { assetIds: [...new Set(params.content.assetIds)] } : {}),
      ...(params.content.aiAssisted !== undefined ? { aiAssisted: params.content.aiAssisted } : {}),
      ...(params.content.publishMode !== undefined ? { publishMode: params.content.publishMode } : {}),
      ...(params.content.workDraft !== undefined ? { workDraft: params.content.workDraft } : {}),
    };

    if (!existing) {
      if (baseVersion !== 0) {
        throw new AppError("VERSION_CONFLICT", {
          message: "草稿不存在或已过期，请比较后重试",
          details: {
            currentVersion: 0,
            expectedVersion: baseVersion,
            serverContent: null,
            clientContent: JSON.stringify(storedPayload),
          },
        });
      }

      const inserted = await client.query<{ id: string; version: string }>(
        `INSERT INTO "drafts" ("user_id", "context", "payload", "expires_at", "version", "created_at", "updated_at")
         VALUES ($1, $2, $3::jsonb, $4, 1, $5, $5)
         RETURNING "id"::text, "version"::text`,
        [params.userId, params.context, JSON.stringify(storedPayload), expiresAt, now],
      );
      await client.query("COMMIT");
      return {
        id: inserted.rows[0]!.id,
        version: Number(inserted.rows[0]!.version),
        status: "saved",
      };
    }

    const isExpired = existing.expires_at.getTime() <= now.getTime();
    const currentVersion = Number(existing.version);

    if (isExpired && baseVersion === 0) {
      const updated = await client.query<{ id: string; version: string }>(
        `UPDATE "drafts"
         SET "payload" = $2::jsonb,
             "version" = "version" + 1,
             "expires_at" = $3,
             "updated_at" = $4
         WHERE "id" = $1
         RETURNING "id"::text, "version"::text`,
        [existing.id, JSON.stringify(storedPayload), expiresAt, now],
      );
      await client.query("COMMIT");
      return {
        id: updated.rows[0]!.id,
        version: Number(updated.rows[0]!.version),
        status: "saved",
      };
    }

    if (baseVersion !== currentVersion) {
      throw new AppError("VERSION_CONFLICT", {
        message: "草稿已在其他标签页或设备更新，请比较双方版本后另存或重试",
        details: {
          currentVersion,
          expectedVersion: baseVersion,
          serverContent: JSON.stringify(existing.payload ?? {}),
          clientContent: JSON.stringify(storedPayload),
        },
      });
    }

    const updated = await client.query<{ id: string; version: string }>(
      `UPDATE "drafts"
       SET "payload" = $2::jsonb,
           "version" = "version" + 1,
           "expires_at" = $3,
           "updated_at" = $4
       WHERE "id" = $1
       RETURNING "id"::text, "version"::text`,
      [existing.id, JSON.stringify(storedPayload), expiresAt, now],
    );
    await client.query("COMMIT");
    return {
      id: updated.rows[0]!.id,
      version: Number(updated.rows[0]!.version),
      status: "saved",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 删除指定场景的本人草稿。
 */
export async function deleteDraft(params: {
  userId: string;
  context: string;
  client?: DbQueryable;
}): Promise<{ ok: boolean }> {
  const db = params.client ?? getAppPool();
  await db.query(
    `DELETE FROM "drafts" WHERE "user_id" = $1 AND "context" = $2`,
    [params.userId, params.context],
  );
  return { ok: true };
}
