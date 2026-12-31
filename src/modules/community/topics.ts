import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import { hydrateCodeCitationsInHtml } from "@/modules/community-read/code-cite-resolve";
import {
  assertAuthorized,
  authorize,
  type AuthActor,
} from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { bindAssetLinks } from "@/modules/media/service";
import { applyAcceptedReputation } from "@/modules/wallet/service";
import { reverseXpEntry } from "@/modules/growth/service";
import { persistRiskSignal } from "@/modules/moderation/scoring";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { enqueueNotification } from "@/modules/notifications/service";
import { recordTaskEvent } from "@/modules/tasks/service";
import { createWorkDraftForTopic } from "@/modules/works/versions";
import type { TopicDto } from "@/contracts/forum";
import type { TopicWorkDraftInput } from "@/contracts/works";
import {
  assertMandatoryConsentsAccepted,
  createRiskReviewCase,
  runContentRiskPipeline,
} from "./guard";
import { getEffectiveRuntimeSection } from "./runtime-settings";
import {
  RENDER_VERSION,
  applyOutboundJumpMap,
  createOutboundLinks,
  renderMarkdown,
  revokeOutboundLinks,
} from "./render";

export const TOPICS_PER_PAGE = 35;
export const TOPIC_SELF_EDIT_WINDOW_MS = 30 * 60 * 1000; // 30 分钟
export const MAX_TOPIC_TAGS = 3;
export const MAX_TOPIC_IMAGES = 10;

export function countCodePoints(input: string): number {
  return [...input].length;
}

export function validateTopicTitle(raw: string): string {
  const trimmed = raw.trim();
  const len = countCodePoints(trimmed);
  if (len < 5 || len > 120) {
    throw new AppError("VALIDATION_ERROR", {
      message: "标题长度须为 5–120 个字符且不能为纯空白",
      details: { field: "title", min: 5, max: 120 },
    });
  }
  return trimmed;
}

export function validateTopicBody(raw: string): string {
  // 仅允许将 CRLF 归一化为 LF，保留首行四空格缩进、Tab 与末尾硬换行
  const normalized = raw.replace(/\r\n/g, "\n");
  const trimmedLen = countCodePoints(normalized.trim());
  const totalLen = countCodePoints(normalized);
  if (trimmedLen < 10 || totalLen > 50_000) {
    throw new AppError("VALIDATION_ERROR", {
      message: "正文长度须为 10–50000 个字符且不能为纯空白",
      details: { field: "body", min: 10, max: 50_000 },
    });
  }
  return normalized;
}

async function resolveAndValidateTagIds(
  client: DbQueryable,
  tagIds: readonly string[],
  maxTags = MAX_TOPIC_TAGS,
): Promise<string[]> {
  if (tagIds.length > maxTags) {
    throw new AppError("VALIDATION_ERROR", {
      message: `每篇主题最多选择 ${maxTags} 个标签`,
      details: { field: "tagIds", max: maxTags, received: tagIds.length },
    });
  }
  const uniqueIds = [...new Set(tagIds)];
  if (uniqueIds.length === 0) return [];

  const res = await client.query<{ id: string; slug: string; status: string }>(
    `SELECT "id"::text, "slug", "status"
     FROM "tags"
     WHERE "id" = ANY($1::bigint[])`,
    [uniqueIds],
  );
  if (res.rows.length !== uniqueIds.length) {
    throw new AppError("VALIDATION_ERROR", {
      message: "包含不存在或已停用的标签",
      details: { field: "tagIds" },
    });
  }

  // 若某个 tag 属于停用状态，尝试按 aliases 归一到启用 canonical tag
  const resolved: string[] = [];
  for (const row of res.rows) {
    if (row.status === "active") {
      resolved.push(row.id);
      continue;
    }
    const aliasRes = await client.query<{ id: string }>(
      `SELECT t."id"::text
       FROM "aliases" a
       INNER JOIN "tags" t ON t."slug" = a."canonical_slug"
       WHERE a."kind" = 'tag' AND a."slug" = $1 AND t."status" = 'active'
       LIMIT 1`,
      [row.slug],
    );
    if (!aliasRes.rows[0]) {
      throw new AppError("VALIDATION_ERROR", {
        message: "所选标签已停用，请重新选择",
        details: { field: "tagIds" },
      });
    }
    resolved.push(aliasRes.rows[0].id);
  }
  return [...new Set(resolved)];
}

export async function recomputeTopicCounters(
  client: DbQueryable,
  topicId: string,
): Promise<{ replyCount: number; lastVisibleFloor: number | null }> {
  const res = await client.query<{ reply_count: string; max_floor: string | null }>(
    `SELECT
       count(*)::text AS reply_count,
       max("floor")::text AS max_floor
     FROM "comments"
     WHERE "topic_id" = $1 AND "status" = 'published' AND "floor" IS NOT NULL`,
    [topicId],
  );
  const replyCount = Number(res.rows[0]?.reply_count ?? 0);
  const lastVisibleFloor = res.rows[0]?.max_floor ? Number(res.rows[0].max_floor) : null;

  await client.query(
    `UPDATE "topics"
     SET "reply_count" = $2,
         "last_visible_floor" = $3
     WHERE "id" = $1`,
    [topicId, String(replyCount), lastVisibleFloor !== null ? String(lastVisibleFloor) : null],
  );
  return { replyCount, lastVisibleFloor };
}

/**
 * 若指定评论正被所在主题采纳或推荐，则原子清空并写 outbox（用于隐藏/撤回/折叠联动）。
 */
export async function clearAcceptanceIfMatches(
  client: PoolClient,
  params: {
    topicId: string;
    commentId: string;
    reason: string;
    now: Date;
  },
): Promise<{ clearedAccepted: boolean; clearedRecommended: boolean }> {
  const res = await client.query<{
    accepted_id: string | null;
    recommended_id: string | null;
    author_id: string;
  }>(
    `SELECT "accepted_id"::text, "recommended_id"::text, "author_id"::text
     FROM "topics"
     WHERE "id" = $1
     FOR UPDATE`,
    [params.topicId],
  );
  const topic = res.rows[0];
  if (!topic) return { clearedAccepted: false, clearedRecommended: false };

  const clearedAccepted = topic.accepted_id === params.commentId;
  const clearedRecommended = topic.recommended_id === params.commentId;

  if (!clearedAccepted && !clearedRecommended) {
    return { clearedAccepted: false, clearedRecommended: false };
  }

  const updated = await client.query<{ version: string }>(
    `UPDATE "topics"
     SET "accepted_id" = CASE WHEN "accepted_id" = $2 THEN NULL ELSE "accepted_id" END,
         "recommended_id" = CASE WHEN "recommended_id" = $2 THEN NULL ELSE "recommended_id" END,
         "version" = "version" + 1,
         "updated_at" = $3
     WHERE "id" = $1
     RETURNING "version"::text`,
    [params.topicId, params.commentId, params.now],
  );
  const nextVersion = Number(updated.rows[0]?.version ?? 1);

  if (clearedAccepted) {
    // 同事务逆回被采纳回答者的信誉奖励（-5，source_key 幂等防重）
    const cmAuthorRes = await client.query<{ author_id: string }>(
      `SELECT "author_id"::text FROM "comments" WHERE "id" = $1`,
      [params.commentId],
    );
    const acceptedAuthorId = cmAuthorRes.rows[0]?.author_id;
    if (acceptedAuthorId) {
      await applyAcceptedReputation(client, {
        topicId: params.topicId,
        commentId: params.commentId,
        authorId: acceptedAuthorId,
        accepted: false,
        revisionTag: `v${nextVersion}`,
      });
    }

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.acceptance_cleared', $2, $3, $4::jsonb, 'pending', 0, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `topic.acceptance_cleared:${params.topicId}:${params.commentId}:v${nextVersion}`,
        params.topicId,
        String(nextVersion),
        JSON.stringify({
          topicId: params.topicId,
          commentId: params.commentId,
          reason: params.reason,
        }),
        params.now,
      ],
    );
  }

  return { clearedAccepted, clearedRecommended };
}

export interface CreateTopicInput {
  title: string;
  body: string;
  categoryId: string;
  tagIds: string[];
  assetIds?: string[];
  aiAssisted: boolean;
  draftId?: string;
  draftVersion?: number;
  signals?: unknown;
  turnstile?: string | null;
  work?: TopicWorkDraftInput;
}

/**
 * 发布新主题（事务内前置强制条款、禁言、沙盒限频、Turnstile、四维风控评分与任务/成长事件联动）。
 */
export async function createTopic(params: {
  actor: AuthActor;
  input: CreateTopicInput;
  now?: Date;
  appUrl?: string;
  remoteIp?: string | null;
}): Promise<{ id: string; version: number; status: "published" | "pending_review"; location: string }> {
  await assertAuthorized(params.actor, "topic:create");
  const actorId = params.actor.id!;
  await assertMandatoryConsentsAccepted(actorId);
  const title = validateTopicTitle(params.input.title);
  const bodyMd = validateTopicBody(params.input.body);
  const assetIds = [...new Set(params.input.assetIds ?? [])];
  if (assetIds.length > MAX_TOPIC_IMAGES) {
    throw new AppError("VALIDATION_ERROR", {
      message: `每篇主题最多上传 ${MAX_TOPIC_IMAGES} 张图片`,
      details: { field: "assetIds", max: MAX_TOPIC_IMAGES },
    });
  }

  const now = params.now ?? new Date();
  const [communityCfg, moderationCfg, featuresCfg, growthCfg] = await Promise.all([
    getEffectiveRuntimeSection("community"),
    getEffectiveRuntimeSection("moderation"),
    getEffectiveRuntimeSection("features"),
    getEffectiveRuntimeSection("growth"),
  ]);
  const rendered = await renderMarkdown(bodyMd, { appUrl: params.appUrl, isPreview: false });

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const catRes = await client.query<{ id: string; is_qa: boolean; status: string }>(
      `SELECT "id"::text, "is_qa", "status" FROM "categories" WHERE "id" = $1`,
      [params.input.categoryId],
    );
    const cat = catRes.rows[0];
    if (!cat || cat.status !== "active") {
      throw new AppError("VALIDATION_ERROR", {
        message: "请选择一个有效的启用分类",
        details: { field: "categoryId" },
      });
    }

    // 统一前置风控管线：禁言 → 沙盒限频 → 遥测 → Turnstile → 四维评分
    const riskResult = await runContentRiskPipeline({
      client,
      userId: actorId,
      categoryId: cat.id,
      kind: "topic",
      bodyMd,
      signals: params.input.signals,
      turnstileToken: params.input.turnstile ?? null,
      appUrl: params.appUrl,
      remoteIp: params.remoteIp ?? null,
      now,
      preloadedModeration: moderationCfg,
      preloadedFeatures: featuresCfg,
    });

    const validTagIds = await resolveAndValidateTagIds(
      client,
      params.input.tagIds,
      communityCfg.maxTags ?? MAX_TOPIC_TAGS,
    );
    const kind = cat.is_qa ? "qa" : "discussion";
    const topicStatus = riskResult.effectiveStatus;

    const insertRes = await client.query<{ id: string; version: string }>(
      `INSERT INTO "topics"
         ("category_id", "author_id", "title", "body_md", "body_html", "toc", "render_version", "kind", "status",
          "locked", "featured", "demoted", "ai_assisted", "last_floor", "reply_count", "last_visible_floor",
          "last_bump_at", "published_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9,
               false, false, $10, $11, 0, 0, NULL, $12, $12, $13, $13)
       RETURNING "id"::text, "version"::text`,
      [
        cat.id,
        actorId,
        title,
        bodyMd,
        rendered.html,
        JSON.stringify(rendered.toc),
        RENDER_VERSION,
        kind,
        topicStatus,
        riskResult.demoted,
        params.input.aiAssisted,
        topicStatus === "published" ? now : null,
        now,
      ],
    );

    const topicId = insertRes.rows[0]!.id;
    const version = Number(insertRes.rows[0]!.version);

    // 可选互动作品扩展草稿（默认普通讨论无此字段；受 works && workSubmissions 双开关门控）
    if (params.input.work) {
      if (!featuresCfg.works || !featuresCfg.workSubmissions) {
        throw new AppError("FORBIDDEN", {
          message: "当前站点未开启互动作品投稿功能",
        });
      }
      await createWorkDraftForTopic(client, {
        topicId,
        actorId,
        draft: params.input.work,
        appUrl: params.appUrl,
        now,
      });
    }

    // 持久化四维风控评分信号
    await persistRiskSignal(client, {
      kind: "topic",
      resourceId: topicId,
      result: riskResult.risk,
      now,
    });

    // 若为待审：同步创建待审案件
    if (topicStatus === "pending_review") {
      await createRiskReviewCase(client, {
        contentKind: "topic",
        resourceId: topicId,
        categoryId: cat.id,
        turnstileManualQueue: riskResult.turnstileManualQueue,
        now,
      });
    }

    // 写入 outbound_links 并回填真实 /jump/{ref}
    if (rendered.outboundLinks.length > 0 && topicStatus === "published") {
      const jumpMap = await createOutboundLinks(client, {
        sourceType: "topic",
        sourceId: topicId,
        sourceVersion: version,
        links: rendered.outboundLinks,
      });
      const finalHtml = applyOutboundJumpMap(rendered.html, jumpMap);
      await client.query(`UPDATE "topics" SET "body_html" = $2 WHERE "id" = $1`, [topicId, finalHtml]);
    }

    // 写入标签关系并累加 usage（DB 触发器 trg_topic_tags_limit 同步兜底）
    for (const tagId of validTagIds) {
      await client.query(
        `INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [topicId, tagId],
      );
      if (topicStatus === "published") {
        await client.query(`UPDATE "tags" SET "usage" = "usage" + 1 WHERE "id" = $1`, [tagId]);
      }
    }

    // 绑定附件并置资产状态为 ready
    if (assetIds.length > 0) {
      await bindAssetLinks(client, {
        assetIds,
        ownerId: actorId,
        kind: "topic",
        resourceId: topicId,
        slot: "body",
      });
    }

    // 仅删除本次发布所关联的精确草稿版本
    if (params.input.draftId && params.input.draftVersion !== undefined) {
      await client.query(
        `DELETE FROM "drafts"
         WHERE "id" = $1 AND "user_id" = $2 AND "version" = $3`,
        [params.input.draftId, actorId, String(params.input.draftVersion)],
      );
    }

    // 写入 outbox 事件（公开时发 topic.published + 24h 延时成长成熟事件；待审时发 topic.pending_review）
    if (topicStatus === "published") {
      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'topic.published', $2, 1, $3::jsonb, 'pending', 0, $4)`,
        [
          `topic.published:${topicId}:v${version}`,
          topicId,
          JSON.stringify({
            topicId,
            authorId: actorId,
            categoryId: cat.id,
            kind,
          }),
          now,
        ],
      );

      // 延迟 24h 成熟结算 XP（不与同步路径重复加分，复用事务前预读配置避免连接池自锁）
      const matureAt = new Date(now.getTime() + (growthCfg.events.matureHours ?? 24) * 3600_000);
      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'content.matured', $2, 1, $3::jsonb, 'pending', 0, $4)
         ON CONFLICT ("event_key") DO NOTHING`,
        [
          `content.matured:topic:${topicId}`,
          actorId,
          JSON.stringify({
            userId: actorId,
            sourceKey: `topic:${topicId}`,
            rawXp: growthCfg.events.topic.xp,
            reason: "主题公开满期成长奖励",
          }),
          matureAt,
        ],
      );

      // 推进首次发帖任务（first_topic）
      await client.query("SAVEPOINT sp_task_first_topic");
      try {
        await recordTaskEvent(client, {
          userId: actorId,
          event: "first_topic",
          eventKey: `first_topic:${topicId}`,
          delta: 1,
          now,
        });
        await client.query("RELEASE SAVEPOINT sp_task_first_topic");
      } catch {
        await client.query("ROLLBACK TO SAVEPOINT sp_task_first_topic").catch(() => {});
        await client.query("RELEASE SAVEPOINT sp_task_first_topic").catch(() => {});
      }
    } else {
      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'topic.pending_review', $2, 1, $3::jsonb, 'pending', 0, $4)`,
        [
          `topic.pending_review:${topicId}:v${version}`,
          topicId,
          JSON.stringify({
            topicId,
            authorId: actorId,
            categoryId: cat.id,
            kind,
          }),
          now,
        ],
      );
    }

    await client.query("COMMIT");
    return {
      id: topicId,
      version,
      status: topicStatus,
      location: `/t/${topicId}`,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 查询公开主题列表（固定 35 条/页，支持分类/标签/sort=active|latest|hot|featured，置顶合并去重并计入 35）。
 */
export async function listTopics(params: {
  category?: string;
  tag?: string;
  sort?: "active" | "latest" | "hot" | "featured";
  page?: number;
  now?: Date;
}) {
  const page = params.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > 10_000) {
    throw new AppError("VALIDATION_ERROR", { message: "页码必须为正整数" });
  }
  const sort = params.sort ?? "active";
  const now = params.now ?? new Date();
  const communityCfg = await getEffectiveRuntimeSection("community");
  const pageSize = communityCfg.topicsPerPage ?? TOPICS_PER_PAGE;
  const maxTags = communityCfg.maxTags ?? MAX_TOPIC_TAGS;
  const db = getAppPool();

  const whereClauses: string[] = [`t."status" = 'published'`, `c."status" = 'active'`];
  const values: unknown[] = [];
  let idx = 1;

  if (params.category) {
    whereClauses.push(`c."slug" = $${idx++}`);
    values.push(params.category);
  }
  if (params.tag) {
    whereClauses.push(`EXISTS (
      SELECT 1 FROM "topic_tags" tt
      INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
      WHERE tt."topic_id" = t."id" AND tg."slug" = $${idx++}
    )`);
    values.push(params.tag);
  }
  if (sort === "featured") {
    whereClauses.push(`t."featured" = true`);
  }

  const whereSql = whereClauses.join(" AND ");
  const countRes = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  if (page > totalPages && !(page === 1 && total === 0)) {
    throw new AppError("NOT_FOUND", {
      message: "页码超出范围",
      details: { lastPage: totalPages, total },
    });
  }

  const offset = (page - 1) * pageSize;
  const nowParam = idx++;
  const limitParam = idx++;
  const offsetParam = idx++;

  let orderSql = `t."last_bump_at" DESC NULLS LAST, t."id" DESC`;
  if (sort === "active") {
    const scopeExpr = params.category ? `('global', 'category')` : `('global')`;
    orderSql = `CASE WHEN t."pin_scope" IN ${scopeExpr} AND (t."pin_until" IS NULL OR t."pin_until" > $${nowParam}) THEN 0 ELSE 1 END ASC, t."last_bump_at" DESC NULLS LAST, t."id" DESC`;
  } else if (sort === "latest") {
    orderSql = `t."published_at" DESC NULLS LAST, t."id" DESC`;
  } else if (sort === "hot") {
    orderSql = `(
      2 * COALESCE((
        SELECT count(DISTINCT cm."author_id")
        FROM "comments" cm
        WHERE cm."topic_id" = t."id"
          AND cm."status" = 'published'
          AND cm."published_at" >= ($${nowParam}::timestamptz - interval '7 days')
      ), 0)
      + t."likes"
      + 3 * t."awards"
    ) DESC, t."last_bump_at" DESC NULLS LAST, t."id" DESC`;
  } else if (sort === "featured") {
    orderSql = `t."published_at" DESC NULLS LAST, t."id" DESC`;
  }

  const rowsRes = await db.query<{
    id: string;
    title: string;
    reply_count: string;
    last_visible_floor: string | null;
    last_bump_at: Date | null;
    locked: boolean;
    featured: boolean;
    pin_scope: string | null;
    pin_until: Date | null;
    ai_assisted: boolean;
    cat_id: string;
    cat_slug: string;
    cat_name: string;
    cat_icon: string;
    cat_color: string;
    cat_is_qa: boolean;
    author_id: string;
    author_username: string;
    author_display_name: string;
    author_avatar_id: string | null;
  }>(
    `SELECT
       t."id"::text, t."title", t."reply_count"::text, t."last_visible_floor"::text,
       t."last_bump_at", t."locked", t."featured", t."pin_scope", t."pin_until", t."ai_assisted",
       c."id"::text AS cat_id, c."slug" AS cat_slug, c."name" AS cat_name,
       c."icon" AS cat_icon, c."color" AS cat_color, c."is_qa" AS cat_is_qa,
       u."id"::text AS author_id, u."username" AS author_username,
       u."display_name" AS author_display_name, u."avatar_id"::text AS author_avatar_id
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE ${whereSql}
     ORDER BY ${orderSql}
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...values, now, pageSize, offset],
  );

  const topicIds = rowsRes.rows.map((r) => r.id);
  const tagsByTopic = new Map<string, Array<{ id: string; slug: string; name: string }>>();
  if (topicIds.length > 0) {
    const tagRes = await db.query<{ topic_id: string; id: string; slug: string; name: string }>(
      `SELECT tt."topic_id"::text, tg."id"::text, tg."slug", tg."name"
       FROM "topic_tags" tt
       INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
       WHERE tt."topic_id" = ANY($1::bigint[])
       ORDER BY tg."id" ASC`,
      [topicIds],
    );
    for (const tr of tagRes.rows) {
      const list = tagsByTopic.get(tr.topic_id) ?? [];
      if (list.length < maxTags) {
        list.push({ id: tr.id, slug: tr.slug, name: tr.name });
        tagsByTopic.set(tr.topic_id, list);
      }
    }
  }

  const items = rowsRes.rows.map((r) => ({
    id: r.id,
    title: r.title,
    category: {
      id: r.cat_id,
      slug: r.cat_slug,
      name: r.cat_name,
      icon: r.cat_icon,
      color: r.cat_color,
      isQa: r.cat_is_qa,
    },
    author: {
      id: r.author_id,
      username: r.author_username,
      displayName: r.author_display_name,
      avatarUrl: r.author_avatar_id ? `/api/uploads/${r.author_avatar_id}` : null,
      isOp: true,
    },
    tags: tagsByTopic.get(r.id) ?? [],
    replyCount: Number(r.reply_count),
    lastVisibleFloor: r.last_visible_floor ? Number(r.last_visible_floor) : null,
    lastBumpAt: r.last_bump_at ? r.last_bump_at.toISOString() : null,
    flags: {
      locked: r.locked,
      featured: r.featured,
      pinned: Boolean(r.pin_scope && (!r.pin_until || r.pin_until.getTime() > now.getTime())),
      aiAssisted: r.ai_assisted,
    },
  }));

  return {
    items,
    page,
    pageSize,
    hasMore: offset + items.length < total,
    total,
  };
}

/**
 * 读取主题详情（严格复核可见性，隐藏/撤下对无权访客返回 404）。
 */
export async function getTopicDetail(params: {
  topicId: string;
  viewer: AuthActor;
  now?: Date;
  client?: DbQueryable;
}): Promise<TopicDto & { toc: unknown[]; kind: string }> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();

  const res = await db.query<{
    id: string;
    title: string;
    body_md: string;
    body_html: string;
    toc: unknown;
    kind: string;
    status: string;
    version: string;
    locked: boolean;
    featured: boolean;
    pin_scope: string | null;
    pin_until: Date | null;
    ai_assisted: boolean;
    demoted: boolean;
    accepted_id: string | null;
    recommended_id: string | null;
    reply_count: string;
    last_visible_floor: string | null;
    last_bump_at: Date | null;
    created_at: Date;
    updated_at: Date;
    cat_id: string;
    cat_slug: string;
    cat_name: string;
    cat_icon: string;
    cat_color: string;
    cat_is_qa: boolean;
    cat_status: string;
    author_id: string;
    author_username: string;
    author_display_name: string;
    author_avatar_id: string | null;
  }>(
    `SELECT
       t."id"::text, t."title", t."body_md", t."body_html", t."toc", t."kind", t."status", t."version"::text,
       t."locked", t."featured", t."pin_scope", t."pin_until", t."ai_assisted", t."demoted",
       t."accepted_id"::text, t."recommended_id"::text,
       t."reply_count"::text, t."last_visible_floor"::text, t."last_bump_at",
       t."created_at", t."updated_at",
       c."id"::text AS cat_id, c."slug" AS cat_slug, c."name" AS cat_name,
       c."icon" AS cat_icon, c."color" AS cat_color, c."is_qa" AS cat_is_qa, c."status" AS cat_status,
       u."id"::text AS author_id, u."username" AS author_username,
       u."display_name" AS author_display_name, u."avatar_id"::text AS author_avatar_id
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE t."id" = $1`,
    [params.topicId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
  }

  const isPublic = row.status === "published" && row.cat_status === "active";
  if (!isPublic) {
    const decision = await authorize(
      params.viewer,
      "topic:read",
      {
        isPublic: false,
        authorId: row.author_id,
        categoryId: row.cat_id,
      },
      { client: db, now },
    );
    if (!decision.allowed) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
  }

  const tagRes = await db.query<{ id: string; slug: string; name: string }>(
    `SELECT tg."id"::text, tg."slug", tg."name"
     FROM "topic_tags" tt
     INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
     WHERE tt."topic_id" = $1
     ORDER BY tg."id" ASC`,
    [row.id],
  );

  const publicStatus =
    row.status === "removed" ? "withdrawn" : row.status === "locked" ? "published" : row.status;

  const hydratedBodyHtml = await hydrateCodeCitationsInHtml(row.body_html, {
    topicId: row.id,
    viewerId: params.viewer.id,
    viewerRole: params.viewer.role,
    db,
  });

  return {
    id: row.id,
    title: row.title,
    bodyHtml: hydratedBodyHtml,
    bodyMd: row.body_md,
    toc: Array.isArray(row.toc) ? row.toc : [],
    kind: row.kind,
    status: publicStatus as TopicDto["status"],
    version: Number(row.version),
    category: {
      id: row.cat_id,
      slug: row.cat_slug,
      name: row.cat_name,
      icon: row.cat_icon as NonNullable<TopicDto["category"]>["icon"],
      color: row.cat_color,
      isQa: row.cat_is_qa,
    },
    author: {
      id: row.author_id,
      username: row.author_username,
      displayName: row.author_display_name,
      avatarUrl: row.author_avatar_id ? `/api/uploads/${row.author_avatar_id}` : null,
      isOp: true,
    },
    tags: tagRes.rows.slice(0, MAX_TOPIC_TAGS),
    replyCount: Number(row.reply_count),
    lastVisibleFloor: row.last_visible_floor ? Number(row.last_visible_floor) : null,
    lastBumpAt: row.last_bump_at ? row.last_bump_at.toISOString() : null,
    acceptedId: row.accepted_id,
    recommendedId: row.recommended_id,
    flags: {
      locked: row.locked,
      featured: row.featured,
      pinned: Boolean(row.pin_scope && (!row.pin_until || row.pin_until.getTime() > now.getTime())),
      aiAssisted: row.ai_assisted,
      demoted: row.demoted,
    },
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface UpdateTopicInput {
  title?: string;
  body?: string;
  categoryId?: string;
  tagIds?: string[];
  assetIds?: string[];
  aiAssisted?: boolean;
}

/**
 * 编辑主题（docs/05）：
 * - 作者 30 分钟内可直接更新并记录 applied revision（不顶帖）
 * - 超出 30 分钟进入 revisions(pending_review)，前台仍展示旧版
 * - 已采纳/已锁定/受处置状态禁自行覆盖
 */
export async function updateTopic(params: {
  actor: AuthActor;
  topicId: string;
  input: UpdateTopicInput;
  ifMatchHeader: string | null | undefined;
  now?: Date;
  appUrl?: string;
}): Promise<{ id: string; version: number; status: string; location: string }> {
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      category_id: string;
      author_id: string;
      title: string;
      body_md: string;
      body_html: string;
      toc: unknown;
      status: string;
      version: string;
      locked: boolean;
      ai_assisted: boolean;
      accepted_id: string | null;
      published_at: Date | null;
      created_at: Date;
    }>(
      `SELECT "id"::text, "category_id"::text, "author_id"::text, "title", "body_md", "body_html",
              "toc", "status", "version"::text, "locked", "ai_assisted", "accepted_id"::text,
              "published_at", "created_at"
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );

    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }

    await assertAuthorized(
      params.actor,
      "topic:edit",
      { authorId: topic.author_id, categoryId: topic.category_id },
      { client, now },
    );

    const currentVersion = Number(topic.version);
    assertIfMatch(params.ifMatchHeader, currentVersion);

    if (topic.locked) {
      throw new AppError("FORBIDDEN", { message: "主题已锁定，不可自行编辑" });
    }
    if (topic.accepted_id !== null) {
      throw new AppError("FORBIDDEN", { message: "主题已有采纳回答，不可自行覆盖正文" });
    }
    if (topic.status !== "published" && topic.status !== "draft" && topic.status !== "pending_review") {
      throw new AppError("FORBIDDEN", { message: "当前主题处于受处置状态，不可自行编辑" });
    }

    const nextTitle = params.input.title !== undefined ? validateTopicTitle(params.input.title) : topic.title;
    const nextBodyMd = params.input.body !== undefined ? validateTopicBody(params.input.body) : topic.body_md;
    const nextAiAssisted = params.input.aiAssisted ?? topic.ai_assisted;
    let nextCategoryId = topic.category_id;

    if (params.input.categoryId !== undefined && params.input.categoryId !== topic.category_id) {
      const catRes = await client.query<{ id: string; status: string }>(
        `SELECT "id"::text, "status" FROM "categories" WHERE "id" = $1`,
        [params.input.categoryId],
      );
      if (!catRes.rows[0] || catRes.rows[0].status !== "active") {
        throw new AppError("VALIDATION_ERROR", {
          message: "请选择有效的启用分类",
          details: { field: "categoryId" },
        });
      }
      nextCategoryId = catRes.rows[0].id;
    }

    const nextTagIds =
      params.input.tagIds !== undefined
        ? await resolveAndValidateTagIds(client, params.input.tagIds)
        : undefined;

    if (params.input.assetIds !== undefined && params.input.assetIds.length > MAX_TOPIC_IMAGES) {
      throw new AppError("VALIDATION_ERROR", {
        message: `每篇主题最多引用 ${MAX_TOPIC_IMAGES} 张图片`,
        details: { field: "assetIds", max: MAX_TOPIC_IMAGES },
      });
    }

    const baseTime = topic.published_at ?? topic.created_at;
    const withinEditWindow = now.getTime() - baseTime.getTime() <= TOPIC_SELF_EDIT_WINDOW_MS;

    if (!withinEditWindow && topic.status === "published") {
      // 超出 30 分钟窗口：写入 pending_review 修订记录，绝不覆盖现有公开正文
      const revRes = await client.query<{ id: string }>(
        `INSERT INTO "revisions"
           ("topic_id", "comment_id", "author_id", "base_version", "snapshot", "status", "created_at", "updated_at")
         VALUES ($1, NULL, $2, $3, $4::jsonb, 'pending_review', $5, $5)
         RETURNING "id"::text`,
        [
          topic.id,
          params.actor.id!,
          String(currentVersion),
          JSON.stringify({
            title: nextTitle,
            bodyMd: nextBodyMd,
            categoryId: nextCategoryId,
            tagIds: nextTagIds,
            assetIds: params.input.assetIds,
            aiAssisted: nextAiAssisted,
          }),
          now,
        ],
      );

      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'topic.revision_submitted', $2, $3, $4::jsonb, 'pending', 0, $5)`,
        [
          `topic.revision_submitted:${topic.id}:rev:${revRes.rows[0]!.id}`,
          topic.id,
          String(currentVersion),
          JSON.stringify({ topicId: topic.id, revisionId: revRes.rows[0]!.id, authorId: params.actor.id }),
          now,
        ],
      );

      await client.query("COMMIT");
      return {
        id: topic.id,
        version: currentVersion,
        status: "pending_review",
        location: `/t/${topic.id}`,
      };
    }

    // 30 分钟窗口内直接更新（编辑不顶帖，不修改 last_bump_at）
    const bodyChanged = nextBodyMd !== topic.body_md;
    const rendered = bodyChanged
      ? await renderMarkdown(nextBodyMd, { appUrl: params.appUrl, isPreview: false })
      : null;

    // 保存编辑前快照
    await client.query(
      `INSERT INTO "revisions"
         ("topic_id", "comment_id", "author_id", "base_version", "snapshot", "status", "created_at", "updated_at")
       VALUES ($1, NULL, $2, $3, $4::jsonb, 'applied', $5, $5)`,
      [
        topic.id,
        params.actor.id!,
        String(currentVersion),
        JSON.stringify({
          title: topic.title,
          bodyMd: topic.body_md,
          categoryId: topic.category_id,
          aiAssisted: topic.ai_assisted,
        }),
        now,
      ],
    );

    const nextVersion = currentVersion + 1;
    let nextBodyHtml = rendered ? rendered.html : topic.body_html;
    const nextToc = rendered ? rendered.toc : topic.toc;

    if (bodyChanged && rendered) {
      await revokeOutboundLinks(client, { sourceType: "topic", sourceId: topic.id });
      if (rendered.outboundLinks.length > 0) {
        const jumpMap = await createOutboundLinks(client, {
          sourceType: "topic",
          sourceId: topic.id,
          sourceVersion: nextVersion,
          links: rendered.outboundLinks,
        });
        nextBodyHtml = applyOutboundJumpMap(rendered.html, jumpMap);
      }
    }

    await client.query(
      `UPDATE "topics"
       SET "title" = $2,
           "body_md" = $3,
           "body_html" = $4,
           "toc" = $5::jsonb,
           "render_version" = CASE WHEN $10 THEN $11 ELSE "render_version" END,
           "category_id" = $6,
           "ai_assisted" = $7,
           "version" = $8,
           "updated_at" = $9
       WHERE "id" = $1`,
      [
        topic.id,
        nextTitle,
        nextBodyMd,
        nextBodyHtml,
        JSON.stringify(nextToc),
        nextCategoryId,
        nextAiAssisted,
        String(nextVersion),
        now,
        bodyChanged,
        RENDER_VERSION,
      ],
    );

    if (nextTagIds !== undefined) {
      const oldTagRes = await client.query<{ tag_id: string }>(
        `SELECT "tag_id"::text FROM "topic_tags" WHERE "topic_id" = $1`,
        [topic.id],
      );
      const oldSet = new Set(oldTagRes.rows.map((r) => r.tag_id));
      const newSet = new Set(nextTagIds);

      for (const oldId of oldSet) {
        if (!newSet.has(oldId)) {
          await client.query(`DELETE FROM "topic_tags" WHERE "topic_id" = $1 AND "tag_id" = $2`, [topic.id, oldId]);
          await client.query(`UPDATE "tags" SET "usage" = GREATEST(0, "usage" - 1) WHERE "id" = $1`, [oldId]);
        }
      }
      for (const newId of newSet) {
        if (!oldSet.has(newId)) {
          await client.query(
            `INSERT INTO "topic_tags" ("topic_id", "tag_id") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [topic.id, newId],
          );
          await client.query(`UPDATE "tags" SET "usage" = "usage" + 1 WHERE "id" = $1`, [newId]);
        }
      }
    }

    if (params.input.assetIds !== undefined) {
      await bindAssetLinks(client, {
        assetIds: params.input.assetIds,
        ownerId: params.actor.id!,
        kind: "topic",
        resourceId: topic.id,
        slot: "body",
        replaceExisting: true,
      });
    }

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.updated', $2, $3, $4::jsonb, 'pending', 0, $5)`,
      [
        `topic.updated:${topic.id}:v${nextVersion}`,
        topic.id,
        String(nextVersion),
        JSON.stringify({ topicId: topic.id, authorId: params.actor.id }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: topic.id,
      version: nextVersion,
      status: topic.status,
      location: `/t/${topic.id}`,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 作者撤回整帖：无回复可直接撤回，有回复拒绝并返回引导申请移除。
 */
export async function withdrawTopic(params: {
  actor: AuthActor;
  topicId: string;
  now?: Date;
}): Promise<{ ok: boolean }> {
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      category_id: string;
      author_id: string;
      status: string;
    }>(
      `SELECT "id"::text, "category_id"::text, "author_id"::text, "status"
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );

    const topic = topicRes.rows[0];
    if (!topic || topic.status === "removed" || topic.status === "deleted") {
      throw new AppError("NOT_FOUND", { message: "主题不存在或已撤回" });
    }

    await assertAuthorized(
      params.actor,
      "topic:withdraw",
      { authorId: topic.author_id, categoryId: topic.category_id },
      { client, now },
    );

    const replyCountRes = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM "comments"
       WHERE "topic_id" = $1 AND "status" IN ('published', 'pending_review', 'hidden')`,
      [topic.id],
    );
    const replyCount = Number(replyCountRes.rows[0]?.count ?? 0);
    if (replyCount > 0) {
      throw new AppError("TOPIC_ACTIVITY_CONFLICT", {
        message: "该主题已有回复，无法直接撤回，请提交「申请移除」进入审核",
        details: {
          replyCount,
          suggestedAction: "request_remove",
          requestKind: "remove",
          requestEndpoint: `/api/topics/${topic.id}/requests`,
        },
      });
    }

    await client.query(
      `UPDATE "topics"
       SET "status" = 'removed',
           "accepted_id" = NULL,
           "recommended_id" = NULL,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [topic.id, now],
    );

    // 回退标签使用数
    await client.query(
      `UPDATE "tags" t
       SET "usage" = GREATEST(0, t."usage" - 1)
       FROM "topic_tags" tt
       WHERE tt."topic_id" = $1 AND tt."tag_id" = t."id"`,
      [topic.id],
    );

    await revokeOutboundLinks(client, { sourceType: "topic", sourceId: topic.id });

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.removed', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `topic.removed:${topic.id}:${now.getTime()}`,
        topic.id,
        JSON.stringify({ topicId: topic.id, actorId: params.actor.id }),
        now,
      ],
    );

    await client.query("COMMIT");
    return { ok: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 采纳或清空问答回答（docs/05）：
 * - 仅问答主题（kind === 'qa'）
 * - 楼主本人可直接采纳/清空；非楼主须具 resolve 权限版主或管理员/所有者（且必填原因 ≥5 字，遵守回避原则）
 * - 目标须为同帖他人的公开、未折叠、未降权、非口令活动回答
 */
export async function acceptTopicAnswer(params: {
  actor: AuthActor;
  topicId: string;
  commentId?: string;
  reason?: string;
  ifMatchHeader: string | null | undefined;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: string; location: string }> {
  const now = params.now ?? new Date();
  const [communityCfg, growthCfg] = await Promise.all([
    getEffectiveRuntimeSection("community"),
    getEffectiveRuntimeSection("growth"),
  ]);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      category_id: string;
      author_id: string;
      title: string;
      kind: string;
      status: string;
      version: string;
      accepted_id: string | null;
    }>(
      `SELECT "id"::text, "category_id"::text, "author_id"::text, "title", "kind", "status", "version"::text, "accepted_id"::text
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );

    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
    if (topic.status !== "published") {
      throw new AppError("FORBIDDEN", { message: "当前主题状态不允许操作采纳" });
    }
    if (topic.kind !== "qa") {
      throw new AppError("VALIDATION_ERROR", { message: "仅问答类型主题支持采纳回答" });
    }

    const currentVersion = Number(topic.version);
    assertIfMatch(params.ifMatchHeader, currentVersion);

    const isOp = Boolean(params.actor.id && params.actor.id === topic.author_id);
    if (isOp) {
      await assertAuthorized(
        params.actor,
        "topic:accept_answer",
        { authorId: topic.author_id, categoryId: topic.category_id },
        { client, now },
      );
    } else {
      const trimmedReason = params.reason?.trim() ?? "";
      if ([...trimmedReason].length < 5) {
        throw new AppError("VALIDATION_ERROR", {
          message: "版主代为采纳或撤销采纳必须填写至少 5 个字符的原因",
          details: { field: "reason" },
        });
      }
      // 先检查无冲突版主/管理权限（若目标评论作者是版主本人也会触发回避）
      let commentAuthorId: string | null = null;
      if (params.commentId) {
        const cmAuthorRes = await client.query<{ author_id: string }>(
          `SELECT "author_id"::text FROM "comments" WHERE "id" = $1 AND "topic_id" = $2`,
          [params.commentId, topic.id],
        );
        commentAuthorId = cmAuthorRes.rows[0]?.author_id ?? null;
      }
      await assertAuthorized(
        params.actor,
        "mod:resolve",
        {
          categoryId: topic.category_id,
          authorId: commentAuthorId,
          targetUserId: commentAuthorId,
        },
        { client, now },
      );
    }

    let nextAcceptedId: string | null = null;
    let nextAcceptedAuthorId: string | null = null;
    let nextAcceptedFloor: number | null = null;
    if (params.commentId) {
      const cmRes = await client.query<{
        id: string;
        topic_id: string;
        author_id: string;
        status: string;
        collapsed: boolean;
        demoted: boolean;
        activity_phrase: boolean;
        floor: string | null;
      }>(
        `SELECT "id"::text, "topic_id"::text, "author_id"::text, "status", "collapsed", "demoted", "activity_phrase", "floor"::text
         FROM "comments"
         WHERE "id" = $1
         FOR UPDATE`,
        [params.commentId],
      );
      const comment = cmRes.rows[0];
      if (!comment || comment.topic_id !== topic.id) {
        throw new AppError("VALIDATION_ERROR", { message: "被采纳回答必须属于当前主题" });
      }
      if (comment.author_id === topic.author_id) {
        throw new AppError("FORBIDDEN", { message: "不可采纳楼主本人的回复" });
      }
      if (comment.status !== "published" || comment.collapsed || comment.demoted || comment.activity_phrase) {
        throw new AppError("VALIDATION_ERROR", { message: "仅可采纳公开、未折叠、未降权且非口令活动的有效回答" });
      }
      nextAcceptedId = comment.id;
      nextAcceptedAuthorId = comment.author_id;
      nextAcceptedFloor = comment.floor ? Number(comment.floor) : null;
    }

    const nextVersion = currentVersion + 1;
    await client.query(
      `UPDATE "topics"
       SET "accepted_id" = $2,
           "version" = $3,
           "updated_at" = $4
       WHERE "id" = $1`,
      [topic.id, nextAcceptedId, String(nextVersion), now],
    );

    // 同事务联动采纳信誉奖励：替换或清空旧回答 -5，采纳新回答 +5
    if (topic.accepted_id !== nextAcceptedId) {
      if (topic.accepted_id) {
        const prevCmRes = await client.query<{ author_id: string }>(
          `SELECT "author_id"::text FROM "comments" WHERE "id" = $1`,
          [topic.accepted_id],
        );
        const prevAuthorId = prevCmRes.rows[0]?.author_id;
        if (prevAuthorId) {
          await applyAcceptedReputation(client, {
            topicId: topic.id,
            commentId: topic.accepted_id,
            authorId: prevAuthorId,
            accepted: false,
            revisionTag: `v${nextVersion}`,
          });
          // 尝试冲正原采纳回答成长经验（仅当存在原账目时才调用，避免空建 growth_accounts）
          await client.query("SAVEPOINT sp_rev_accept_xp");
          try {
            const origXp = await client.query(
              `SELECT 1 FROM "xp_entries" WHERE "user_id" = $1 AND "source_key" = $2 LIMIT 1`,
              [prevAuthorId, `accepted:${topic.id}:${topic.accepted_id}`],
            );
            if (origXp.rowCount && origXp.rowCount > 0) {
              await reverseXpEntry(client, {
                userId: prevAuthorId,
                originalSourceKey: `accepted:${topic.id}:${topic.accepted_id}`,
                reversalSourceKey: `accepted_rev:${topic.id}:${topic.accepted_id}:v${nextVersion}`,
                reason: "采纳状态被更换或撤销",
                now,
              });
            }
            await client.query("RELEASE SAVEPOINT sp_rev_accept_xp");
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT sp_rev_accept_xp").catch(() => {});
            await client.query("RELEASE SAVEPOINT sp_rev_accept_xp").catch(() => {});
          }
        }
      }
      if (nextAcceptedId && nextAcceptedAuthorId) {
        await applyAcceptedReputation(client, {
          topicId: topic.id,
          commentId: nextAcceptedId,
          authorId: nextAcceptedAuthorId,
          accepted: true,
          revisionTag: `v${nextVersion}`,
        });

        const repliesPerPage = communityCfg.repliesPerPage ?? 30;
        const floorNum = nextAcceptedFloor ?? 1;
        const floorPage = Math.max(1, Math.ceil(floorNum / repliesPerPage));
        const link = floorPage > 1
          ? `/t/${topic.id}?page=${floorPage}#floor-${floorNum}`
          : `/t/${topic.id}#floor-${floorNum}`;

        // 采纳站内通知 + 可选邮件
        await enqueueNotification(
          {
            recipientId: nextAcceptedAuthorId,
            actorId: params.actor.id ?? undefined,
            eventKey: `topic:accepted:${topic.id}:${nextAcceptedId}`,
            kind: "accepted",
            target: {
              topicId: topic.id,
              commentId: nextAcceptedId,
              floor: floorNum,
              title: topic.title,
              link,
            },
          },
          client,
        );
        await enqueueDomainMailJob({
          client,
          userId: nextAcceptedAuthorId,
          template: "notification_accepted",
          eventKey: `mail:notification_accepted:${topic.id}:${nextAcceptedId}`,
          variables: {
            id: topic.id,
            title: topic.title,
            page: floorPage,
            floor: floorNum,
          },
        });

        // 推进 useful_answers 任务（累计 5 次有用回答并授 helper 徽章）
        await client.query("SAVEPOINT sp_task_useful_answers");
        try {
          await recordTaskEvent(client, {
            userId: nextAcceptedAuthorId,
            event: "useful_answers",
            eventKey: `accepted:${topic.id}:${nextAcceptedId}`,
            delta: 1,
            now,
          });
          await client.query("RELEASE SAVEPOINT sp_task_useful_answers");
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT sp_task_useful_answers").catch(() => {});
          await client.query("RELEASE SAVEPOINT sp_task_useful_answers").catch(() => {});
        }

        // 延时 24h 成熟结算采纳 XP（不与同步路径重复加分）
        const matureAt = new Date(now.getTime() + (growthCfg.events.matureHours ?? 24) * 3600_000);
        await client.query(
          `INSERT INTO "outbox"
             ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
           VALUES ($1, 'answer.matured', $2, 1, $3::jsonb, 'pending', 0, $4)
           ON CONFLICT ("event_key") DO NOTHING`,
          [
            `answer.matured:${topic.id}:${nextAcceptedId}`,
            nextAcceptedAuthorId,
            JSON.stringify({
              userId: nextAcceptedAuthorId,
              sourceKey: `accepted:${topic.id}:${nextAcceptedId}`,
              rawXp: growthCfg.events.accepted.xp,
              reason: "回答被采纳满期成长奖励",
            }),
            matureAt,
          ],
        );
      }
    }

    if (!isOp) {
      await client.query(
        `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
        [
          params.actor.id,
          nextAcceptedId ? "topic.accept_answer.mod" : "topic.clear_answer.mod",
          `topic:${topic.id}`,
          params.reason?.trim() ?? null,
          JSON.stringify({ previousAcceptedId: topic.accepted_id, nextAcceptedId }),
          params.requestId,
        ],
      );
    }

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', 0, $6)`,
      [
        `topic.accept:${topic.id}:v${nextVersion}`,
        nextAcceptedId ? "topic.answer_accepted" : "topic.acceptance_cleared",
        topic.id,
        String(nextVersion),
        JSON.stringify({
          topicId: topic.id,
          previousAcceptedId: topic.accepted_id,
          acceptedId: nextAcceptedId,
          actorId: params.actor.id,
        }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: topic.id,
      version: nextVersion,
      status: "published",
      location: `/t/${topic.id}`,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
