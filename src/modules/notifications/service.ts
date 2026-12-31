import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { stripCodeCiteDirectives } from "@/lib/code-cite";
import { AppError } from "@/lib/http/errors";
import { sanitizeReturnTo } from "@/lib/http/security";
import type {
  BlockedUserItem,
  EnqueueNotificationInput,
  FollowTargetType,
  FollowingListItem,
  MyPostListItem,
  MyPostStatusFilter,
  NotificationKind,
  NotificationTargetMeta,
  NotificationViewItem,
  NotificationsListResult,
} from "./types";

/**
 * 通知优先级（docs/05）：直接提及 > 被回复 > 订阅；其他按语义有序分级。
 */
export const NOTIFICATION_PRIORITY: Record<NotificationKind, number> = {
  mention: 100,
  reply: 80,
  accepted: 70,
  featured: 60,
  award: 50,
  subscribed: 40,
  moderation: 30,
  system: 20,
  giveaway: 15,
  growth: 10,
};

const SECURITY_OR_MOD_KINDS = new Set<NotificationKind>(["moderation", "system"]);

export function getNotificationPriority(kind: string): number {
  return NOTIFICATION_PRIORITY[kind as NotificationKind] ?? 0;
}

export function buildKindLabel(kind: NotificationKind): string {
  switch (kind) {
    case "mention":
      return "提到了你";
    case "reply":
      return "回复了你";
    case "subscribed":
      return "有新回复";
    case "accepted":
      return "回答被采纳";
    case "featured":
      return "主题被设为精华";
    case "award":
      return "收到 1 点打赏";
    case "moderation":
      return "审核与治理通知";
    case "system":
      return "系统公告";
    case "giveaway":
      return "活动动态";
    case "growth":
      return "成长动态";
  }
}

function asMeta(raw: unknown): NotificationTargetMeta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    topicId: typeof obj.topicId === "string" ? obj.topicId : undefined,
    commentId: typeof obj.commentId === "string" ? obj.commentId : undefined,
    floor: typeof obj.floor === "number" && Number.isInteger(obj.floor) ? obj.floor : undefined,
    actorId: typeof obj.actorId === "string" ? obj.actorId : undefined,
    actorName: typeof obj.actorName === "string" ? obj.actorName : undefined,
    actorUsername: typeof obj.actorUsername === "string" ? obj.actorUsername : undefined,
    title: typeof obj.title === "string" ? obj.title : undefined,
    excerpt: typeof obj.excerpt === "string" ? obj.excerpt : undefined,
    link: typeof obj.link === "string" ? obj.link : undefined,
  };
}

/**
 * 入队站内通知：
 * - 严格排除自己给自己发通知
 * - 按 (recipient_id, event_key) 去重
 * - 同事件高优先级覆盖低优先级（mention > reply > subscribed）
 */
export async function enqueueNotification(
  input: EnqueueNotificationInput,
  client?: PoolClient,
): Promise<{ id: string; kind: NotificationKind; upgraded: boolean } | null> {
  if (input.actorId && input.actorId === input.recipientId) {
    return null;
  }

  const db = client ?? getAppPool();
  const incomingPriority = getNotificationPriority(input.kind);

  const safeTarget: NotificationTargetMeta = {
    ...input.target,
    ...(input.target.link
      ? { link: sanitizeReturnTo(input.target.link, "/notifications") }
      : {}),
  };

  // 使用事务级 UPSERT 保证高并发同 event_key 仅留一条且取最高优先级
  const existingRes = await db.query<{
    id: string;
    kind: NotificationKind;
  }>(
    `SELECT "id"::text, "kind"
     FROM "notifications"
     WHERE "recipient_id" = $1 AND "event_key" = $2`,
    [input.recipientId, input.eventKey],
  );

  const existing = existingRes.rows[0];
  if (existing) {
    const existingPriority = getNotificationPriority(existing.kind);
    if (incomingPriority <= existingPriority) {
      return { id: existing.id, kind: existing.kind, upgraded: false };
    }
    const updRes = await db.query<{ id: string; kind: NotificationKind }>(
      `UPDATE "notifications"
       SET "kind" = $3,
           "target" = $4::jsonb,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
         AND "recipient_id" = $2
         AND (
           CASE "kind"
             WHEN 'mention' THEN 100
             WHEN 'reply' THEN 80
             WHEN 'accepted' THEN 70
             WHEN 'featured' THEN 60
             WHEN 'award' THEN 50
             WHEN 'subscribed' THEN 40
             WHEN 'moderation' THEN 30
             WHEN 'system' THEN 20
             WHEN 'giveaway' THEN 15
             WHEN 'growth' THEN 10
             ELSE 0
           END
         ) < $5
       RETURNING "id"::text, "kind"`,
      [
        existing.id,
        input.recipientId,
        input.kind,
        JSON.stringify(safeTarget),
        incomingPriority,
      ],
    );
    const updated = updRes.rows[0];
    if (updated) {
      return { id: updated.id, kind: updated.kind, upgraded: true };
    }
    return { id: existing.id, kind: existing.kind, upgraded: false };
  }

  const insRes = await db.query<{ id: string; kind: NotificationKind }>(
    `INSERT INTO "notifications" ("recipient_id", "event_key", "kind", "target")
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT ("recipient_id", "event_key") DO UPDATE
       SET "kind" = CASE
             WHEN (
               CASE EXCLUDED."kind"
                 WHEN 'mention' THEN 100
                 WHEN 'reply' THEN 80
                 WHEN 'accepted' THEN 70
                 WHEN 'featured' THEN 60
                 WHEN 'award' THEN 50
                 WHEN 'subscribed' THEN 40
                 WHEN 'moderation' THEN 30
                 WHEN 'system' THEN 20
                 WHEN 'giveaway' THEN 15
                 WHEN 'growth' THEN 10
                 ELSE 0
               END
             ) > (
               CASE "notifications"."kind"
                 WHEN 'mention' THEN 100
                 WHEN 'reply' THEN 80
                 WHEN 'accepted' THEN 70
                 WHEN 'featured' THEN 60
                 WHEN 'award' THEN 50
                 WHEN 'subscribed' THEN 40
                 WHEN 'moderation' THEN 30
                 WHEN 'system' THEN 20
                 WHEN 'giveaway' THEN 15
                 WHEN 'growth' THEN 10
                 ELSE 0
               END
             )
             THEN EXCLUDED."kind"
             ELSE "notifications"."kind"
           END,
           "target" = CASE
             WHEN (
               CASE EXCLUDED."kind"
                 WHEN 'mention' THEN 100
                 WHEN 'reply' THEN 80
                 WHEN 'accepted' THEN 70
                 WHEN 'featured' THEN 60
                 WHEN 'award' THEN 50
                 WHEN 'subscribed' THEN 40
                 WHEN 'moderation' THEN 30
                 WHEN 'system' THEN 20
                 WHEN 'giveaway' THEN 15
                 WHEN 'growth' THEN 10
                 ELSE 0
               END
             ) > (
               CASE "notifications"."kind"
                 WHEN 'mention' THEN 100
                 WHEN 'reply' THEN 80
                 WHEN 'accepted' THEN 70
                 WHEN 'featured' THEN 60
                 WHEN 'award' THEN 50
                 WHEN 'subscribed' THEN 40
                 WHEN 'moderation' THEN 30
                 WHEN 'system' THEN 20
                 WHEN 'giveaway' THEN 15
                 WHEN 'growth' THEN 10
                 ELSE 0
               END
             )
             THEN EXCLUDED."target"
             ELSE "notifications"."target"
           END,
           "updated_at" = now()
     RETURNING "id"::text, "kind"`,
    [input.recipientId, input.eventKey, input.kind, JSON.stringify(safeTarget)],
  );
  const row = insRes.rows[0]!;
  return { id: row.id, kind: row.kind, upgraded: false };
}

/**
 * 批量读取通知列表并实时复核每个目标主题/回复的可见性与屏蔽状态。
 * - 已隐藏/撤回/删除的原内容绝不泄漏标题或正文摘要
 * - 必要安全与治理通知（moderation / system）不受个人屏蔽影响
 */
export async function listNotifications(
  userId: string,
  options: { page?: number; pageSize?: number; unreadOnly?: boolean } = {},
): Promise<NotificationsListResult> {
  const pool = getAppPool();
  const safePage = Math.max(1, Math.trunc(options.page ?? 1));
  const safeSize = Math.min(50, Math.max(1, Math.trunc(options.pageSize ?? 20)));
  const offset = (safePage - 1) * safeSize;
  const unreadOnly = Boolean(options.unreadOnly);

  const filterSql = unreadOnly
    ? `"recipient_id" = $1 AND "read_at" IS NULL`
    : `"recipient_id" = $1`;

  const [countRes, unreadRes, latestRes, rowsRes, blocksRes] = await Promise.all([
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "notifications" WHERE ${filterSql}`,
      [userId],
    ),
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "notifications" WHERE "recipient_id" = $1 AND "read_at" IS NULL`,
      [userId],
    ),
    pool.query<{ max_id: string | null }>(
      `SELECT MAX("id")::text AS max_id FROM "notifications" WHERE "recipient_id" = $1`,
      [userId],
    ),
    pool.query<{
      id: string;
      kind: NotificationKind;
      target: unknown;
      read_at: Date | null;
      created_at: Date;
    }>(
      `SELECT "id"::text, "kind", "target", "read_at", "created_at"
       FROM "notifications"
       WHERE ${filterSql}
       ORDER BY "id" DESC
       LIMIT $2 OFFSET $3`,
      [userId, safeSize, offset],
    ),
    pool.query<{ blocked_id: string }>(
      `SELECT "blocked_id"::text FROM "blocks" WHERE "user_id" = $1`,
      [userId],
    ),
  ]);

  const blockedSet = new Set(blocksRes.rows.map((r) => r.blocked_id));
  const total = Number(countRes.rows[0]?.count ?? "0");
  const unreadCount = Number(unreadRes.rows[0]?.count ?? "0");
  const latestId = latestRes.rows[0]?.max_id ?? null;

  const parsedRows = rowsRes.rows.map((row) => ({
    row,
    meta: asMeta(row.target),
  }));

  const topicIds = new Set<string>();
  const commentIds = new Set<string>();
  for (const { meta } of parsedRows) {
    if (meta.topicId && /^[1-9][0-9]*$/.test(meta.topicId)) topicIds.add(meta.topicId);
    if (meta.commentId && /^[1-9][0-9]*$/.test(meta.commentId)) commentIds.add(meta.commentId);
  }

  const topicMap = new Map<
    string,
    { id: string; title: string; status: string; authorId: string }
  >();
  if (topicIds.size > 0) {
    const tRes = await pool.query<{
      id: string;
      title: string;
      status: string;
      author_id: string;
    }>(
      `SELECT "id"::text, "title", "status", "author_id"::text
       FROM "topics"
       WHERE "id" = ANY($1::bigint[])`,
      [Array.from(topicIds)],
    );
    for (const t of tRes.rows) {
      topicMap.set(t.id, {
        id: t.id,
        title: t.title,
        status: t.status,
        authorId: t.author_id,
      });
    }
  }

  const commentMap = new Map<
    string,
    {
      id: string;
      topicId: string;
      topicTitle: string;
      topicStatus: string;
      status: string;
      floor: number | null;
      authorId: string;
      excerpt: string;
    }
  >();
  if (commentIds.size > 0) {
    const cRes = await pool.query<{
      id: string;
      topic_id: string;
      topic_title: string;
      topic_status: string;
      status: string;
      floor: string | null;
      author_id: string;
      excerpt: string;
    }>(
      `SELECT
         c."id"::text,
         c."topic_id"::text,
         t."title" AS topic_title,
         t."status" AS topic_status,
         c."status",
         c."floor"::text,
         c."author_id"::text,
         c."body_md" AS excerpt
       FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       WHERE c."id" = ANY($1::bigint[])`,
      [Array.from(commentIds)],
    );
    for (const c of cRes.rows) {
      commentMap.set(c.id, {
        id: c.id,
        topicId: c.topic_id,
        topicTitle: c.topic_title,
        topicStatus: c.topic_status,
        status: c.status,
        floor: c.floor ? Number(c.floor) : null,
        authorId: c.author_id,
        excerpt: stripCodeCiteDirectives(c.excerpt).replace(/\s+/g, " ").trim().slice(0, 120),
      });
    }
  }

  const items: NotificationViewItem[] = parsedRows.map(({ row, meta }) => {
    const isEssential = SECURITY_OR_MOD_KINDS.has(row.kind);

    // 若关联回复，优先按回复+父主题实时权限复核
    if (meta.commentId) {
      const c = commentMap.get(meta.commentId);
      const isVisible =
        c !== undefined &&
        c.status === "published" &&
        (c.topicStatus === "published" || c.topicStatus === "locked");

      if (!isVisible) {
        return {
          id: row.id,
          kind: row.kind,
          title: "此内容已不可见",
          excerpt: "",
          link: "/notifications",
          available: false,
          readAt: row.read_at ? row.read_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
          actorName: null,
          actorUsername: null,
        };
      }

      if (!isEssential && blockedSet.has(c.authorId)) {
        return {
          id: row.id,
          kind: row.kind,
          title: "来自已屏蔽成员的通知",
          excerpt: "",
          link: "/following",
          available: false,
          readAt: row.read_at ? row.read_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
          actorName: null,
          actorUsername: null,
        };
      }

      const floorPage = c.floor && c.floor > 0 ? Math.floor((c.floor - 1) / 30) + 1 : 1;
      const hash = c.floor ? `#floor-${c.floor}` : "#replies";
      const link = `/t/${c.topicId}${floorPage > 1 ? `?page=${floorPage}` : ""}${hash}`;

      return {
        id: row.id,
        kind: row.kind,
        title: c.topicTitle,
        excerpt: c.excerpt,
        link,
        available: true,
        readAt: row.read_at ? row.read_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        actorName: meta.actorName ?? null,
        actorUsername: meta.actorUsername ?? null,
      };
    }

    // 若关联主题，实时复核主题状态
    if (meta.topicId) {
      const t = topicMap.get(meta.topicId);
      const isVisible =
        t !== undefined &&
        (t.status === "published" || t.status === "locked" || (isEssential && t.authorId === userId));

      if (!isVisible) {
        return {
          id: row.id,
          kind: row.kind,
          title: "此内容已不可见",
          excerpt: "",
          link: "/notifications",
          available: false,
          readAt: row.read_at ? row.read_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
          actorName: null,
          actorUsername: null,
        };
      }

      if (!isEssential && meta.actorId && blockedSet.has(meta.actorId)) {
        return {
          id: row.id,
          kind: row.kind,
          title: "来自已屏蔽成员的通知",
          excerpt: "",
          link: "/following",
          available: false,
          readAt: row.read_at ? row.read_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
          actorName: null,
          actorUsername: null,
        };
      }

      const fallbackLink = isEssential && t.status !== "published" && t.status !== "locked"
        ? "/me/posts"
        : `/t/${t.id}`;

      return {
        id: row.id,
        kind: row.kind,
        title: t.title,
        excerpt: meta.excerpt ? meta.excerpt.replace(/\s+/g, " ").trim() : "",
        link: sanitizeReturnTo(meta.link ?? fallbackLink, fallbackLink),
        available: true,
        readAt: row.read_at ? row.read_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        actorName: meta.actorName ?? null,
        actorUsername: meta.actorUsername ?? null,
      };
    }

    // 系统/安全通知或无主题引用通知
    if (!isEssential && meta.actorId && blockedSet.has(meta.actorId)) {
      return {
        id: row.id,
        kind: row.kind,
        title: "来自已屏蔽成员的通知",
        excerpt: "",
        link: "/following",
        available: false,
        readAt: row.read_at ? row.read_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        actorName: null,
        actorUsername: null,
      };
    }

    return {
      id: row.id,
      kind: row.kind,
      title: meta.title ?? buildKindLabel(row.kind),
      excerpt: meta.excerpt ? meta.excerpt.replace(/\s+/g, " ").trim() : "",
      link: sanitizeReturnTo(meta.link, "/notifications"),
      available: true,
      readAt: row.read_at ? row.read_at.toISOString() : null,
      createdAt: row.created_at.toISOString(),
      actorName: meta.actorName ?? null,
      actorUsername: meta.actorUsername ?? null,
    };
  });

  return {
    items,
    page: safePage,
    pageSize: safeSize,
    hasMore: offset + items.length < total,
    total,
    unreadCount,
    latestId,
  };
}

/**
 * 标读通知：
 * - 支持按 ids 精确标读或按 throughId 截止游标全部已读（<= throughId，绝不误清新到达消息）
 * - 支持幂等键防重放异常
 */
export async function markNotificationsRead(params: {
  userId: string;
  ids?: string[];
  throughId?: string;
  idempotencyKey?: string;
}): Promise<{ ok: true; updated: number }> {
  const pool = getAppPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    if (params.idempotencyKey) {
      const scope = `u:${params.userId}:POST:/api/notifications/read`;
      const reqHash = crypto
        .createHash("sha256")
        .update(JSON.stringify({ ids: params.ids ?? null, throughId: params.throughId ?? null }))
        .digest("hex");

      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`${scope}:${params.idempotencyKey}`],
      );

      const prev = await client.query<{
        request_hash: string;
        result_ref: string;
        expires_at: Date;
      }>(
        `SELECT "request_hash", "result_ref", "expires_at"
         FROM "idempotency"
         WHERE "scope" = $1 AND "idem_key" = $2`,
        [scope, params.idempotencyKey],
      );
      if (prev.rows[0] && prev.rows[0].expires_at.getTime() > Date.now()) {
        if (prev.rows[0].request_hash !== reqHash) {
          throw new AppError("IDEMPOTENCY_CONFLICT");
        }
        const saved = JSON.parse(prev.rows[0].result_ref) as { ok: true; updated: number };
        await client.query("COMMIT");
        return saved;
      }

      const updated = await executeMarkRead(client, params.userId, params.ids, params.throughId);
      const result = { ok: true as const, updated };

      await client.query(
        `INSERT INTO "idempotency" ("scope", "idem_key", "request_hash", "result_ref", "status", "expires_at")
         VALUES ($1, $2, $3, $4, 'completed', now() + interval '24 hours')
         ON CONFLICT ("scope", "idem_key") DO UPDATE
           SET "request_hash" = EXCLUDED."request_hash",
               "result_ref" = EXCLUDED."result_ref",
               "expires_at" = EXCLUDED."expires_at",
               "updated_at" = now()`,
        [scope, params.idempotencyKey, reqHash, JSON.stringify(result)],
      );

      await client.query("COMMIT");
      return result;
    }

    const updated = await executeMarkRead(client, params.userId, params.ids, params.throughId);
    await client.query("COMMIT");
    return { ok: true, updated };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function executeMarkRead(
  client: PoolClient,
  userId: string,
  ids?: string[],
  throughId?: string,
): Promise<number> {
  if (ids && ids.length > 0 && throughId) {
    const res = await client.query(
      `UPDATE "notifications"
       SET "read_at" = now(), "version" = "version" + 1, "updated_at" = now()
       WHERE "recipient_id" = $1
         AND "read_at" IS NULL
         AND ("id" = ANY($2::bigint[]) OR "id" <= $3::bigint)`,
      [userId, ids, throughId],
    );
    return res.rowCount ?? 0;
  }
  if (ids && ids.length > 0) {
    const res = await client.query(
      `UPDATE "notifications"
       SET "read_at" = now(), "version" = "version" + 1, "updated_at" = now()
       WHERE "recipient_id" = $1
         AND "read_at" IS NULL
         AND "id" = ANY($2::bigint[])`,
      [userId, ids],
    );
    return res.rowCount ?? 0;
  }
  if (throughId) {
    const res = await client.query(
      `UPDATE "notifications"
       SET "read_at" = now(), "version" = "version" + 1, "updated_at" = now()
       WHERE "recipient_id" = $1
         AND "read_at" IS NULL
         AND "id" <= $2::bigint`,
      [userId, throughId],
    );
    return res.rowCount ?? 0;
  }
  throw new AppError("VALIDATION_ERROR", { message: "需提供 ids 或 throughId" });
}

/**
 * 更新关注关系（topic / comment / category / tag）。
 */
export async function setFollowing(params: {
  userId: string;
  targetType: FollowTargetType;
  targetId: string;
  enabled: boolean;
}): Promise<{ ok: true }> {
  const pool = getAppPool();

  if (!params.enabled) {
    await pool.query(
      `DELETE FROM "follows"
       WHERE "user_id" = $1 AND "kind" = $2 AND "resource_id" = $3`,
      [params.userId, params.targetType, params.targetId],
    );
    return { ok: true };
  }

  // 校验目标存在且可关注
  if (params.targetType === "topic") {
    const check = await pool.query(
      `SELECT 1 FROM "topics" WHERE "id" = $1 AND "status" IN ('published', 'locked')`,
      [params.targetId],
    );
    if (check.rows.length === 0) throw new AppError("NOT_FOUND", { message: "目标主题不存在或不可见" });
  } else if (params.targetType === "comment") {
    const check = await pool.query(
      `SELECT 1 FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       WHERE c."id" = $1 AND c."status" = 'published' AND t."status" IN ('published', 'locked')`,
      [params.targetId],
    );
    if (check.rows.length === 0) throw new AppError("NOT_FOUND", { message: "目标回复不存在或不可见" });
  } else if (params.targetType === "category") {
    const check = await pool.query(
      `SELECT 1 FROM "categories" WHERE "id" = $1 AND "status" = 'active'`,
      [params.targetId],
    );
    if (check.rows.length === 0) throw new AppError("NOT_FOUND", { message: "目标分类不存在" });
  } else if (params.targetType === "tag") {
    const check = await pool.query(
      `SELECT 1 FROM "tags" WHERE "id" = $1 AND "status" = 'active'`,
      [params.targetId],
    );
    if (check.rows.length === 0) throw new AppError("NOT_FOUND", { message: "目标标签不存在" });
  }

  await pool.query(
    `INSERT INTO "follows" ("user_id", "kind", "resource_id")
     VALUES ($1, $2, $3)
     ON CONFLICT ("user_id", "kind", "resource_id") DO NOTHING`,
    [params.userId, params.targetType, params.targetId],
  );
  return { ok: true };
}

/**
 * 关注列表（实时复核目标可见性）。
 */
export async function listFollowing(
  userId: string,
  page = 1,
  pageSize = 30,
): Promise<{
  items: FollowingListItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  const pool = getAppPool();
  const safePage = Math.max(1, Math.trunc(page));
  const safeSize = Math.min(50, Math.max(1, Math.trunc(pageSize)));
  const offset = (safePage - 1) * safeSize;

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "follows" WHERE "user_id" = $1`,
      [userId],
    ),
    pool.query<{
      id: string;
      kind: FollowTargetType;
      resource_id: string;
      created_at: Date;
      t_title: string | null;
      t_status: string | null;
      cat_slug: string | null;
      cat_name: string | null;
      cat_color: string | null;
      tag_slug: string | null;
      tag_name: string | null;
      c_topic_id: string | null;
      c_topic_title: string | null;
      c_topic_status: string | null;
      c_status: string | null;
      c_floor: string | null;
    }>(
      `SELECT
         f."id"::text,
         f."kind",
         f."resource_id"::text,
         f."created_at",
         t."title" AS t_title,
         t."status" AS t_status,
         cat."slug" AS cat_slug,
         cat."name" AS cat_name,
         cat."color" AS cat_color,
         tag."slug" AS tag_slug,
         tag."name" AS tag_name,
         c."topic_id"::text AS c_topic_id,
         ct."title" AS c_topic_title,
         ct."status" AS c_topic_status,
         c."status" AS c_status,
         c."floor"::text AS c_floor
       FROM "follows" f
       LEFT JOIN "topics" t ON f."kind" = 'topic' AND t."id" = f."resource_id"
       LEFT JOIN "categories" cat ON f."kind" = 'category' AND cat."id" = f."resource_id"
       LEFT JOIN "tags" tag ON f."kind" = 'tag' AND tag."id" = f."resource_id"
       LEFT JOIN "comments" c ON f."kind" = 'comment' AND c."id" = f."resource_id"
       LEFT JOIN "topics" ct ON ct."id" = c."topic_id"
       WHERE f."user_id" = $1
       ORDER BY f."created_at" DESC, f."id" DESC
       LIMIT $2 OFFSET $3`,
      [userId, safeSize, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.count ?? "0");
  const items: FollowingListItem[] = rowsRes.rows.map((r) => {
    if (r.kind === "topic") {
      const available = r.t_status === "published" || r.t_status === "locked";
      return {
        id: r.id,
        targetType: "topic",
        targetId: r.resource_id,
        createdAt: r.created_at.toISOString(),
        available,
        title: available ? r.t_title ?? "主题" : "此主题已不可见",
        link: available ? `/t/${r.resource_id}` : "/following",
        color: null,
      };
    }
    if (r.kind === "category") {
      const available = r.cat_slug !== null;
      return {
        id: r.id,
        targetType: "category",
        targetId: r.resource_id,
        createdAt: r.created_at.toISOString(),
        available,
        title: available ? r.cat_name ?? r.cat_slug! : "分类已移除",
        link: available ? `/c/${r.cat_slug}` : "/following",
        color: r.cat_color,
      };
    }
    if (r.kind === "tag") {
      const available = r.tag_slug !== null;
      return {
        id: r.id,
        targetType: "tag",
        targetId: r.resource_id,
        createdAt: r.created_at.toISOString(),
        available,
        title: available ? `#${r.tag_name ?? r.tag_slug!}` : "标签已移除",
        link: available ? `/tag/${r.tag_slug}` : "/following",
        color: null,
      };
    }
    const available =
      r.c_status === "published" &&
      (r.c_topic_status === "published" || r.c_topic_status === "locked");
    const floor = r.c_floor ? Number(r.c_floor) : null;
    const p = floor && floor > 0 ? Math.floor((floor - 1) / 30) + 1 : 1;
    return {
      id: r.id,
      targetType: "comment",
      targetId: r.resource_id,
      createdAt: r.created_at.toISOString(),
      available,
      title: available ? `${r.c_topic_title ?? "主题"} #${floor ?? ""}` : "此回复已不可见",
      link:
        available && r.c_topic_id && floor
          ? `/t/${r.c_topic_id}${p > 1 ? `?page=${p}` : ""}#floor-${floor}`
          : "/following",
      color: null,
    };
  });

  return {
    items,
    page: safePage,
    pageSize: safeSize,
    hasMore: offset + items.length < total,
    total,
  };
}

/**
 * 更新屏蔽关系（禁止屏蔽自己）。
 */
export async function setBlock(params: {
  userId: string;
  blockedUserId: string;
  enabled: boolean;
}): Promise<{ ok: true }> {
  if (params.userId === params.blockedUserId) {
    throw new AppError("VALIDATION_ERROR", { message: "不能屏蔽自己" });
  }
  const pool = getAppPool();

  if (!params.enabled) {
    await pool.query(
      `DELETE FROM "blocks" WHERE "user_id" = $1 AND "blocked_id" = $2`,
      [params.userId, params.blockedUserId],
    );
    return { ok: true };
  }

  const targetRes = await pool.query(
    `SELECT 1 FROM "users" WHERE "id" = $1 AND "status" <> 'erased'`,
    [params.blockedUserId],
  );
  if (targetRes.rows.length === 0) {
    throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
  }

  await pool.query(
    `INSERT INTO "blocks" ("user_id", "blocked_id")
     VALUES ($1, $2)
     ON CONFLICT ("user_id", "blocked_id") DO NOTHING`,
    [params.userId, params.blockedUserId],
  );
  return { ok: true };
}

/**
 * 查询当前用户的屏蔽名单。
 */
export async function listBlocks(userId: string): Promise<BlockedUserItem[]> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    blocked_id: string;
    username: string;
    display_name: string;
    created_at: Date;
  }>(
    `SELECT
       b."id"::text,
       b."blocked_id"::text,
       u."username",
       u."display_name",
       b."created_at"
     FROM "blocks" b
     INNER JOIN "users" u ON u."id" = b."blocked_id"
     WHERE b."user_id" = $1
     ORDER BY b."created_at" DESC`,
    [userId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    userId: r.blocked_id,
    username: r.username,
    displayName: r.display_name,
    createdAt: r.created_at.toISOString(),
  }));
}

/**
 * 查询本人稿件列表（/api/account/posts 与 /me/posts）。
 */
export async function listMyPosts(
  userId: string,
  options: { status?: MyPostStatusFilter; page?: number; pageSize?: number } = {},
): Promise<{
  items: MyPostListItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  const pool = getAppPool();
  const safePage = Math.max(1, Math.trunc(options.page ?? 1));
  const safeSize = Math.min(50, Math.max(1, Math.trunc(options.pageSize ?? 20)));
  const offset = (safePage - 1) * safeSize;

  const whereParts: string[] = [`t."author_id" = $1`];
  const values: unknown[] = [userId];

  if (options.status === "solved") {
    whereParts.push(`t."accepted_id" IS NOT NULL`);
  } else if (options.status === "pending_requests") {
    whereParts.push(
      `EXISTS (SELECT 1 FROM "topic_requests" tr WHERE tr."topic_id" = t."id" AND tr."status" = 'submitted')`,
    );
  } else if (options.status === "withdrawn") {
    whereParts.push(`t."status" IN ('removed', 'deleted')`);
  } else if (options.status === "rejected") {
    whereParts.push(
      `EXISTS (SELECT 1 FROM "revisions" r WHERE r."topic_id" = t."id" AND r."status" = 'rejected')`,
    );
  } else if (options.status) {
    values.push(options.status);
    whereParts.push(`t."status" = $${values.length}`);
  } else {
    whereParts.push(`t."status" <> 'deleted'`);
  }

  const whereSql = whereParts.join(" AND ");

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "topics" t WHERE ${whereSql}`,
      values,
    ),
    pool.query<{
      id: string;
      title: string;
      status: string;
      locked: boolean;
      reply_count: string;
      accepted_id: string | null;
      created_at: Date;
      updated_at: Date;
      cat_name: string;
      cat_slug: string;
      cat_color: string;
    }>(
      `SELECT
         t."id"::text,
         t."title",
         t."status",
         t."locked",
         t."reply_count"::text,
         t."accepted_id"::text,
         t."created_at",
         t."updated_at",
         c."name" AS cat_name,
         c."slug" AS cat_slug,
         c."color" AS cat_color
       FROM "topics" t
       INNER JOIN "categories" c ON c."id" = t."category_id"
       WHERE ${whereSql}
       ORDER BY t."updated_at" DESC, t."id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, safeSize, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.count ?? "0");
  const items: MyPostListItem[] = rowsRes.rows.map((r) => {
    const replyCount = Number(r.reply_count);
    const editable =
      (r.status === "published" || r.status === "pending_review") &&
      !r.locked &&
      !r.accepted_id;
    const withdrawable =
      (r.status === "published" || r.status === "pending_review") && replyCount === 0;
    const link =
      r.status === "published" || r.status === "locked"
        ? `/t/${r.id}`
        : `/t/${r.id}/edit`;

    return {
      id: r.id,
      title: r.title,
      status: r.status,
      categoryName: r.cat_name,
      categorySlug: r.cat_slug,
      categoryColor: r.cat_color,
      replyCount,
      acceptedId: r.accepted_id,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      link,
      canEdit: editable,
      canWithdraw: withdrawable,
      reviewReason: null,
    };
  });

  return {
    items,
    page: safePage,
    pageSize: safeSize,
    hasMore: offset + items.length < total,
    total,
  };
}
