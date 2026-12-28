import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { authorize, type AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import type { AssetDto } from "@/contracts/forum";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { processAndSanitizeImage, type UploadPurpose } from "./images";
import {
  createStorageAdapterFromEnv,
  deriveAvatarVariantKey,
  generateObjectKey,
  type StorageAdapter,
} from "./storage";

export const ORPHAN_GRACE_HOURS = 24;

export interface UploadImageAssetInput {
  ownerId: string;
  purpose: UploadPurpose;
  alt?: string | null;
  rawBuffer: Buffer;
  storage?: StorageAdapter;
  client?: DbQueryable;
}

/**
 * 上传并处理图片：校验魔数与像素、去 EXIF 重编码、写入私有存储，初始状态为 quarantined。
 */
export async function uploadImageAsset(
  input: UploadImageAssetInput,
): Promise<AssetDto> {
  const storage = input.storage ?? createStorageAdapterFromEnv();
  const db = input.client ?? getAppPool();

  const communityCfg = await getEffectiveRuntimeSection("community");
  const processed = await processAndSanitizeImage(input.rawBuffer, input.purpose, {
    maxBytes: communityCfg.maxImageBytes,
  });
  const prefix =
    input.purpose === "avatar"
      ? "avatars"
      : input.purpose === "brand"
        ? "brand"
        : "uploads";
  const objectKey = generateObjectKey(prefix, processed.primary.ext);

  await storage.put(objectKey, processed.primary.buffer, processed.primary.mime);
  let smallKey: string | null = null;
  try {
    if (processed.avatarSmall) {
      smallKey = deriveAvatarVariantKey(objectKey, 64);
      await storage.put(smallKey, processed.avatarSmall.buffer, processed.avatarSmall.mime);
    }

    const safeAlt = input.alt ? input.alt.trim().slice(0, 200) : null;
    const res = await db.query<{
      id: string;
      mime: string;
      bytes: string;
      width: number;
      height: number;
    }>(
      `INSERT INTO "assets"
         ("owner_id", "object_key", "mime", "bytes", "width", "height", "digest", "status", "alt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'quarantined', $8)
       RETURNING "id"::text, "mime", "bytes"::text, "width", "height"`,
      [
        input.ownerId,
        objectKey,
        processed.primary.mime,
        String(processed.primary.bytes),
        processed.primary.width,
        processed.primary.height,
        processed.primary.digest,
        safeAlt,
      ],
    );

    const row = res.rows[0]!;
    return {
      id: row.id,
      url: `/api/uploads/${row.id}`,
      mime: row.mime as "image/webp" | "image/jpeg" | "image/png",
      bytes: Number(row.bytes),
      width: row.width,
      height: row.height,
    };
  } catch (err) {
    // 数据库写入失败时清理已落盘对象
    await storage.delete(objectKey).catch(() => {});
    if (smallKey) await storage.delete(smallKey).catch(() => {});
    throw err;
  }
}

/**
 * 事务内将 quarantined/ready 图片绑定至父资源（asset_links）并置为 ready。
 */
export async function bindAssetLinks(
  client: DbQueryable,
  params: {
    assetIds: readonly string[];
    ownerId: string;
    kind: "topic" | "comment" | "user" | "announcement" | "brand";
    resourceId: string;
    slot?: string;
    replaceExisting?: boolean;
  },
): Promise<void> {
  const uniqueIds = [...new Set(params.assetIds)];
  const slot = params.slot ?? "body";

  if (params.replaceExisting) {
    await client.query(
      `DELETE FROM "asset_links"
       WHERE "kind" = $1 AND "resource_id" = $2 AND "slot" = $3`,
      [params.kind, params.resourceId, slot],
    );
  }

  if (uniqueIds.length === 0) return;

  // 锁定目标资产行并校验所有权
  const assetRes = await client.query<{
    id: string;
    owner_id: string;
    status: string;
  }>(
    `SELECT "id"::text, "owner_id"::text, "status"
     FROM "assets"
     WHERE "id" = ANY($1::bigint[])
     ORDER BY "id" ASC
     FOR UPDATE`,
    [uniqueIds],
  );

  if (assetRes.rows.length !== uniqueIds.length) {
    throw new AppError("VALIDATION_ERROR", {
      message: "引用的部分图片不存在或已被清理",
    });
  }

  for (const row of assetRes.rows) {
    if (row.owner_id !== params.ownerId) {
      throw new AppError("FORBIDDEN", {
        message: "无权引用其他用户的图片资源",
      });
    }
    if (row.status !== "quarantined" && row.status !== "ready") {
      throw new AppError("VALIDATION_ERROR", {
        message: "引用的图片状态不可用",
      });
    }
  }

  for (const assetId of uniqueIds) {
    await client.query(
      `INSERT INTO "asset_links" ("asset_id", "kind", "resource_id", "slot")
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("asset_id", "kind", "resource_id", "slot") DO NOTHING`,
      [assetId, params.kind, params.resourceId, slot],
    );
  }

  await client.query(
    `UPDATE "assets"
     SET "status" = 'ready', "updated_at" = now()
     WHERE "id" = ANY($1::bigint[]) AND "status" = 'quarantined'`,
    [uniqueIds],
  );
}

/**
 * 判断特定引用记录的父资源是否对当前 viewer 可见。
 */
async function isLinkVisibleToViewer(
  db: DbQueryable,
  link: { kind: string; resource_id: string },
  viewer: AuthActor,
): Promise<boolean> {
  if (link.kind === "topic") {
    const res = await db.query<{
      status: string;
      author_id: string;
      category_id: string;
      cat_status: string;
    }>(
      `SELECT t."status", t."author_id"::text, t."category_id"::text, c."status" AS cat_status
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE t."id" = $1`,
      [link.resource_id],
    );
    const topic = res.rows[0];
    if (!topic) return false;
    const isPublic =
      (topic.status === "published" || topic.status === "locked") &&
      topic.cat_status === "active";
    if (isPublic) return true;
    const decision = await authorize(
      viewer,
      "topic:read",
      {
        isPublic: false,
        authorId: topic.author_id,
        categoryId: topic.category_id,
      },
      { client: db },
    );
    return decision.allowed;
  }

  if (link.kind === "comment") {
    const res = await db.query<{
      status: string;
      author_id: string;
      topic_status: string;
      topic_category_id: string;
      cat_status: string;
    }>(
      `SELECT cm."status", cm."author_id"::text,
              t."status" AS topic_status, t."category_id"::text AS topic_category_id,
              c."status" AS cat_status
       FROM "comments" cm
       INNER JOIN "topics" t ON t."id" = cm."topic_id"
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE cm."id" = $1`,
      [link.resource_id],
    );
    const cm = res.rows[0];
    if (!cm) return false;
    const isPublic =
      cm.status === "published" &&
      (cm.topic_status === "published" || cm.topic_status === "locked") &&
      cm.cat_status === "active";
    if (isPublic) return true;
    const decision = await authorize(
      viewer,
      "topic:read",
      {
        isPublic: false,
        authorId: cm.author_id,
        categoryId: cm.topic_category_id,
      },
      { client: db },
    );
    return decision.allowed;
  }

  if (link.kind === "user") {
    const res = await db.query<{ id: string; status: string }>(
      `SELECT "id"::text, "status" FROM "users" WHERE "id" = $1`,
      [link.resource_id],
    );
    const user = res.rows[0];
    if (!user) return false;
    if (user.status === "active" || user.status === "restricted") return true;
    return Boolean(viewer.id && (viewer.id === user.id || viewer.role === "admin" || viewer.role === "owner"));
  }

  if (link.kind === "announcement") {
    const res = await db.query<{ status: string }>(
      `SELECT "status" FROM "announcements" WHERE "id" = $1`,
      [link.resource_id],
    );
    const row = res.rows[0];
    if (!row) return false;
    if (row.status === "published" || row.status === "active") return true;
    return viewer.role === "admin" || viewer.role === "owner";
  }

  if (link.kind === "brand") {
    const res = await db.query<{ state: string }>(
      `SELECT "state" FROM "settings" WHERE "id" = $1 AND "config_key" = 'brand'`,
      [link.resource_id],
    );
    const row = res.rows[0];
    if (!row) return false;
    if (row.state === "published") return true;
    // 草稿与历史归档修订仅管理员/所有者可见，访客与普通成员统一 404
    return viewer.role === "admin" || viewer.role === "owner";
  }

  return false;
}

export interface AuthorizedAssetBinary {
  id: string;
  mime: string;
  buffer: Buffer;
  digest: string;
  isPublic: boolean;
}

/**
 * 实时复核权限并读取受控图片二进制内容（docs/09）。
 * - 未绑定引用的 quarantined 草稿图：仅本人可读，他人统一 404
 * - 已就绪 ready 但所有引用均已移除：拒绝读取（404）
 * - 存在引用：至少存在一条对当前 viewer 可见的父资源才放行，否则 404
 */
export async function authorizeAndReadAsset(params: {
  assetId: string;
  viewer: AuthActor;
  variant?: "default" | "avatar64";
  storage?: StorageAdapter;
  client?: DbQueryable;
}): Promise<AuthorizedAssetBinary> {
  const db = params.client ?? getAppPool();
  const storage = params.storage ?? createStorageAdapterFromEnv();

  const res = await db.query<{
    id: string;
    owner_id: string;
    object_key: string;
    mime: string;
    digest: string;
    status: string;
  }>(
    `SELECT "id"::text, "owner_id"::text, "object_key", "mime", "digest", "status"
     FROM "assets"
     WHERE "id" = $1`,
    [params.assetId],
  );
  const asset = res.rows[0];
  if (!asset) {
    throw new AppError("NOT_FOUND", { message: "图片不存在或不可见" });
  }

  const linkRes = await db.query<{ kind: string; resource_id: string }>(
    `SELECT "kind", "resource_id"::text FROM "asset_links" WHERE "asset_id" = $1`,
    [asset.id],
  );

  let isPublic = false;

  if (linkRes.rows.length === 0) {
    // 只有未发布的 quarantined 草稿图允许所有者本人读取；
    // 一旦已发布资产被移除最后一条引用（status === 'ready' 且 links 为空），立即拒绝读取。
    if (asset.status !== "quarantined") {
      throw new AppError("NOT_FOUND", { message: "图片不存在或不可见" });
    }
    if (!params.viewer.id || params.viewer.id !== asset.owner_id) {
      throw new AppError("NOT_FOUND", { message: "图片不存在或不可见" });
    }
  } else {
    let allowed = false;
    for (const link of linkRes.rows) {
      const visible = await isLinkVisibleToViewer(db, link, params.viewer);
      if (visible) {
        allowed = true;
        // 遍历至确认匿名可见性，避免管理员先命中草稿/归档引用时误判 isPublic=false
        const guestVisible = await isLinkVisibleToViewer(db, link, { id: null, role: "guest" });
        if (guestVisible) {
          isPublic = true;
          break;
        }
      }
    }
    if (!allowed) {
      throw new AppError("NOT_FOUND", { message: "图片不存在或不可见" });
    }
  }

  const readKey =
    params.variant === "avatar64"
      ? deriveAvatarVariantKey(asset.object_key, 64)
      : asset.object_key;
  let buffer = await storage.get(readKey);
  if (!buffer && params.variant === "avatar64") {
    buffer = await storage.get(asset.object_key);
  }
  if (!buffer) {
    throw new AppError("NOT_FOUND", { message: "图片对象不可用" });
  }

  return {
    id: asset.id,
    mime: asset.mime,
    buffer,
    digest: asset.digest,
    isPublic,
  };
}

export interface OrphanCleanupResult {
  deletedCount: number;
  deletedIds: string[];
  skippedProtectedIds: string[];
  failedIds: string[];
}

/**
 * 清理孤儿图片资产（默认超过 24 小时、无 asset_links、无头像引用、无未过期草稿保护）。
 * 有任何引用或草稿保护的资产绝不会被删除。
 */
export async function cleanupOrphanAssets(
  options: {
    now?: Date;
    olderThanHours?: number;
    limit?: number;
    storage?: StorageAdapter;
  } = {},
): Promise<OrphanCleanupResult> {
  const now = options.now ?? new Date();
  const hours = options.olderThanHours ?? ORPHAN_GRACE_HOURS;
  const cutoff = new Date(now.getTime() - hours * 60 * 60 * 1000);
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const storage = options.storage ?? createStorageAdapterFromEnv();
  const pool = getAppPool();

  // 1. 收集所有未过期草稿中受保护的 assetId
  const draftRes = await pool.query<{ asset_ids: unknown }>(
    `SELECT "payload"->'assetIds' AS asset_ids
     FROM "drafts"
     WHERE "expires_at" > $1 AND jsonb_typeof("payload"->'assetIds') = 'array'`,
    [now],
  );
  const protectedIds = new Set<string>();
  for (const row of draftRes.rows) {
    if (Array.isArray(row.asset_ids)) {
      for (const item of row.asset_ids) {
        if (typeof item === "string" && /^[1-9][0-9]*$/.test(item)) {
          protectedIds.add(item);
        }
      }
    }
  }

  // 2. 筛选超过宽限期且没有任何 asset_links / avatar_id 引用的候选资产
  const candRes = await pool.query<{ id: string; object_key: string }>(
    `SELECT a."id"::text, a."object_key"
     FROM "assets" a
     WHERE a."created_at" < $1
       AND NOT EXISTS (SELECT 1 FROM "asset_links" l WHERE l."asset_id" = a."id")
       AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."avatar_id" = a."id")
     ORDER BY a."created_at" ASC
     LIMIT $2`,
    [cutoff, limit],
  );

  const deletedIds: string[] = [];
  const skippedProtectedIds: string[] = [];
  const failedIds: string[] = [];

  for (const cand of candRes.rows) {
    if (protectedIds.has(cand.id)) {
      skippedProtectedIds.push(cand.id);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const lockRes = await client.query<{ id: string; object_key: string }>(
        `SELECT a."id"::text, a."object_key"
         FROM "assets" a
         WHERE a."id" = $1
           AND NOT EXISTS (SELECT 1 FROM "asset_links" l WHERE l."asset_id" = a."id")
           AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."avatar_id" = a."id")
         FOR UPDATE SKIP LOCKED`,
        [cand.id],
      );
      if (!lockRes.rows[0]) {
        await client.query("ROLLBACK");
        skippedProtectedIds.push(cand.id);
        continue;
      }

      await client.query(`DELETE FROM "assets" WHERE "id" = $1`, [cand.id]);
      await client.query("COMMIT");

      // DB 删除成功后再删除存储对象（包括可能的 64px 头像变体）
      await storage.delete(cand.object_key).catch(() => {});
      if (cand.object_key.startsWith("avatars/")) {
        await storage.delete(deriveAvatarVariantKey(cand.object_key, 64)).catch(() => {});
      }
      deletedIds.push(cand.id);
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      failedIds.push(cand.id);
    } finally {
      client.release();
    }
  }

  return {
    deletedCount: deletedIds.length,
    deletedIds,
    skippedProtectedIds,
    failedIds,
  };
}
