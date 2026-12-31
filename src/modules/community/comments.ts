import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import {
  hydrateCodeCitationsBatch,
  hydrateCodeCitationsInHtml,
} from "@/modules/community-read/code-cite-resolve";
import {
  assertAuthorized,
  authorize,
  type AuthActor,
} from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { bindAssetLinks } from "@/modules/media/service";
import { persistRiskSignal } from "@/modules/moderation/scoring";
import { validateAndInsertCommentExperience } from "@/modules/works/experience";
import type { CommentDto, ReplyWriteDto } from "@/contracts/forum";
import type { CommentExperienceInput } from "@/contracts/works";
import type { JoinByReply, ParticipationDto } from "@/contracts/roles";
import {
  finalizeCommentGiveawayEntry,
  onCommentEditedForGiveaway,
  prepareCommentGiveawayEntry,
  settlePendingCommentEntryOnPublish,
} from "@/modules/giveaways/comment-entry-hook";
import {
  assertMandatoryConsentsAccepted,
  createRiskReviewCase,
  dispatchCommentNotifications,
  runContentRiskPipeline,
} from "./guard";
import { getEffectiveRuntimeSection } from "./runtime-settings";
import {
  RENDER_VERSION,
  applyOutboundJumpMap,
  createOutboundLinks,
  ensureHtmlAnchorScope,
  renderMarkdown,
  revokeOutboundLinks,
} from "./render";
import { clearAcceptanceIfMatches, countCodePoints, recomputeTopicCounters } from "./topics";

export const REPLIES_PER_PAGE = 30;
export const MAX_COMMENT_IMAGES = 4;
export const HOT_SCORE_THRESHOLD = 5;
export const HOT_COMMENT_LIMIT = 3;

export function floorToPage(floor: number): number {
  return Math.max(1, Math.ceil(floor / REPLIES_PER_PAGE));
}

export function buildFloorLocation(topicId: string, floor: number): string {
  const page = floorToPage(floor);
  return page > 1 ? `/t/${topicId}?page=${page}#floor-${floor}` : `/t/${topicId}?page=1#floor-${floor}`;
}

function validateCommentBody(raw: string): string {
  // 仅允许将 CRLF 归一化为 LF，保留首行四空格缩进、Tab 与末尾硬换行
  const normalized = raw.replace(/\r\n/g, "\n");
  const trimmedLen = countCodePoints(normalized.trim());
  const totalLen = countCodePoints(normalized);
  if (trimmedLen < 1 || totalLen > 10_000) {
    throw new AppError("VALIDATION_ERROR", {
      message: "回复正文长度须为 1–10000 个字符且不能为纯空白",
      details: { field: "body", min: 1, max: 10_000 },
    });
  }
  return normalized;
}

export interface CreateCommentInput {
  body: string;
  parentId?: string;
  assetIds?: string[];
  aiAssisted: boolean;
  draftId?: string;
  draftVersion?: number;
  participation?: JoinByReply;
  experience?: CommentExperienceInput;
  signals?: unknown;
  turnstile?: string | null;
}

/**
 * 发表回复（M4-06 核心并发安全 + RC1-F004/F005/F010/F011/F007）：
 * 1. 前置强制条款重签检查
 * 2. 先锁主题行 `FOR UPDATE` 校验未锁定、可见、`parentId` 属同帖且可引用
 * 3. 执行禁言、沙盒限频、遥测、Turnstile、四维风控评分
 * 4. 待审不取楼号（floor = NULL），同步创建待审 cases
 * 5. 公开时原子分配楼号并触发 @提及 / 回复 / 订阅 站内通知与可选邮件
 */
export async function createComment(params: {
  actor: AuthActor;
  topicId: string;
  input: CreateCommentInput;
  initialStatus?: "published" | "pending_review";
  now?: Date;
  appUrl?: string;
  remoteIp?: string | null;
}): Promise<ReplyWriteDto> {
  await assertAuthorized(params.actor, "comment:create");
  const actorId = params.actor.id!;
  await assertMandatoryConsentsAccepted(actorId);
  const bodyMd = validateCommentBody(params.input.body);
  const assetIds = [...new Set(params.input.assetIds ?? [])];
  if (assetIds.length > MAX_COMMENT_IMAGES) {
    throw new AppError("VALIDATION_ERROR", {
      message: `每条回复最多上传 ${MAX_COMMENT_IMAGES} 张图片`,
      details: { field: "assetIds", max: MAX_COMMENT_IMAGES },
    });
  }

  const now = params.now ?? new Date();
  const [communityCfg, moderationCfg, featuresCfg] = await Promise.all([
    getEffectiveRuntimeSection("community"),
    getEffectiveRuntimeSection("moderation"),
    getEffectiveRuntimeSection("features"),
  ]);
  const repliesPerPage = communityCfg.repliesPerPage ?? REPLIES_PER_PAGE;
  const rendered = await renderMarkdown(bodyMd, { appUrl: params.appUrl, isPreview: false });

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 1. 严格先锁主题行
    const topicRes = await client.query<{
      id: string;
      title: string;
      author_id: string;
      status: string;
      locked: boolean;
      category_id: string;
    }>(
      `SELECT "id"::text, "title", "author_id"::text, "status", "locked", "category_id"::text
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );

    const topic = topicRes.rows[0];
    if (!topic || topic.status !== "published") {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
    if (topic.locked) {
      throw new AppError("FORBIDDEN", { message: "主题已锁定，无法新增回复" });
    }

    // 2. 校验可选引用回复同帖且可引用
    let parentAuthorId: string | null = null;
    if (params.input.parentId) {
      const parentRes = await client.query<{ id: string; topic_id: string; author_id: string; status: string }>(
        `SELECT "id"::text, "topic_id"::text, "author_id"::text, "status"
         FROM "comments"
         WHERE "id" = $1`,
        [params.input.parentId],
      );
      const parent = parentRes.rows[0];
      if (!parent || parent.topic_id !== topic.id || parent.status === "pending_review" || parent.status === "deleted") {
        throw new AppError("VALIDATION_ERROR", {
          message: "被引用的回复不属于当前主题或不可引用",
          details: { field: "parentId" },
        });
      }
      parentAuthorId = parent.author_id;
    }

    // 3. 评论同步报名校验（严格锁序：主题 → 活动 → 用户；未传 participation 返回 null）
    const giveawayCtx = await prepareCommentGiveawayEntry(client, {
      topicId: topic.id,
      topicAuthorId: topic.author_id,
      actorId,
      bodyMd,
      participation: params.input.participation,
      now,
    });
    const isActivityPhrase = giveawayCtx?.isActivityPhrase ?? false;

    // 4. 统一前置风控管线：禁言 → 沙盒限频 → 遥测 → Turnstile → 四维评分
    const riskResult = await runContentRiskPipeline({
      client,
      userId: actorId,
      categoryId: topic.category_id,
      kind: "comment",
      bodyMd,
      topicId: topic.id,
      isActivityPhrase,
      signals: params.input.signals,
      turnstileToken: params.input.turnstile ?? null,
      appUrl: params.appUrl,
      remoteIp: params.remoteIp ?? null,
      now,
      preloadedModeration: moderationCfg,
      preloadedFeatures: featuresCfg,
    });
    const targetStatus: "published" | "pending_review" =
      params.initialStatus === "pending_review" ? "pending_review" : riskResult.effectiveStatus;

    // 5. 若为待审：不分配楼号、不增加回复计数或顶帖时间
    if (targetStatus === "pending_review") {
      const inserted = await client.query<{ id: string; version: string }>(
        `INSERT INTO "comments"
           ("topic_id", "author_id", "floor", "parent_id", "body_md", "body_html", "render_version",
            "status", "collapsed", "demoted", "ai_assisted", "activity_phrase",
            "published_at", "created_at", "updated_at")
         VALUES ($1, $2, NULL, $3, $4, $5, $6, 'pending_review', false, false, $7, $8, NULL, $9, $9)
         RETURNING "id"::text, "version"::text`,
        [
          topic.id,
          actorId,
          params.input.parentId ?? null,
          bodyMd,
          rendered.html,
          RENDER_VERSION,
          params.input.aiAssisted,
          isActivityPhrase,
          now,
        ],
      );
      const commentId = inserted.rows[0]!.id;
      const version = Number(inserted.rows[0]!.version);
      const scopedPendingHtml = ensureHtmlAnchorScope(rendered.html, `c-${commentId}`);
      if (scopedPendingHtml !== rendered.html) {
        await client.query(`UPDATE "comments" SET "body_html" = $2 WHERE "id" = $1`, [
          commentId,
          scopedPendingHtml,
        ]);
      }

      await persistRiskSignal(client, {
        kind: "comment",
        resourceId: commentId,
        result: riskResult.risk,
        now,
      });
      await createRiskReviewCase(client, {
        contentKind: "comment",
        resourceId: commentId,
        categoryId: topic.category_id,
        turnstileManualQueue: riskResult.turnstileManualQueue,
        now,
      });

      let participation: ParticipationDto | undefined;
      if (giveawayCtx) {
        participation = await finalizeCommentGiveawayEntry(client, {
          context: giveawayCtx,
          actorId,
          commentId,
          commentVersion: version,
          commentStatus: "pending_review",
        });
      }

      if (params.input.experience) {
        await validateAndInsertCommentExperience(client, {
          commentId,
          topicId: topic.id,
          experience: params.input.experience,
          now,
        });
      }

      if (assetIds.length > 0) {
        await bindAssetLinks(client, {
          assetIds,
          ownerId: actorId,
          kind: "comment",
          resourceId: commentId,
          slot: "body",
        });
      }

      if (params.input.draftId && params.input.draftVersion !== undefined) {
        await client.query(
          `DELETE FROM "drafts" WHERE "id" = $1 AND "user_id" = $2 AND "version" = $3`,
          [params.input.draftId, actorId, String(params.input.draftVersion)],
        );
      }

      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'comment.pending_review', $2, 1, $3::jsonb, 'pending', 0, $4)`,
        [
          `comment.pending_review:${commentId}:v${version}`,
          commentId,
          JSON.stringify({ topicId: topic.id, commentId, authorId: actorId }),
          now,
        ],
      );

      await client.query("COMMIT");
      return {
        id: commentId,
        version,
        status: "pending_review",
        ...(participation ? { participation } : {}),
      };
    }

    // 5. 正式公开：原子分配楼号 + 更新计数、末回与顶帖时间（纯口令回复不顶帖）
    const floorRes = await client.query<{ last_floor: string }>(
      `UPDATE "topics"
       SET "last_floor" = "last_floor" + 1
       WHERE "id" = $1
       RETURNING "last_floor"::text`,
      [topic.id],
    );
    const assignedFloor = Number(floorRes.rows[0]!.last_floor);

    const inserted = await client.query<{ id: string; version: string }>(
      `INSERT INTO "comments"
         ("topic_id", "author_id", "floor", "parent_id", "body_md", "body_html", "render_version",
          "status", "collapsed", "demoted", "ai_assisted", "activity_phrase",
          "published_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'published', false, $8, $9, $10, $11, $11, $11)
       RETURNING "id"::text, "version"::text`,
      [
        topic.id,
        actorId,
        String(assignedFloor),
        params.input.parentId ?? null,
        bodyMd,
        rendered.html,
        RENDER_VERSION,
        riskResult.demoted,
        params.input.aiAssisted,
        isActivityPhrase,
        now,
      ],
    );

    const commentId = inserted.rows[0]!.id;
    const version = Number(inserted.rows[0]!.version);

    await persistRiskSignal(client, {
      kind: "comment",
      resourceId: commentId,
      result: riskResult.risk,
      now,
    });

    let participation: ParticipationDto | undefined;
    if (giveawayCtx) {
      participation = await finalizeCommentGiveawayEntry(client, {
        context: giveawayCtx,
        actorId,
        commentId,
        commentVersion: version,
        commentStatus: "published",
        assignedFloor,
      });
    }

    if (params.input.experience) {
      await validateAndInsertCommentExperience(client, {
        commentId,
        topicId: topic.id,
        experience: params.input.experience,
        now,
      });
    }

    let finalHtml = rendered.html;
    if (rendered.outboundLinks.length > 0) {
      const jumpMap = await createOutboundLinks(client, {
        sourceType: "comment",
        sourceId: commentId,
        sourceVersion: version,
        links: rendered.outboundLinks,
      });
      finalHtml = applyOutboundJumpMap(finalHtml, jumpMap);
    }
    finalHtml = ensureHtmlAnchorScope(finalHtml, `c-${commentId}`);
    if (finalHtml !== rendered.html) {
      await client.query(`UPDATE "comments" SET "body_html" = $2 WHERE "id" = $1`, [commentId, finalHtml]);
    }

    if (isActivityPhrase) {
      await client.query(
        `UPDATE "topics"
         SET "reply_count" = "reply_count" + 1,
             "last_visible_floor" = GREATEST(COALESCE("last_visible_floor", 0), $2),
             "updated_at" = $3
         WHERE "id" = $1`,
        [topic.id, String(assignedFloor), now],
      );
    } else {
      await client.query(
        `UPDATE "topics"
         SET "reply_count" = "reply_count" + 1,
             "last_visible_floor" = GREATEST(COALESCE("last_visible_floor", 0), $2),
             "last_bump_at" = $3,
             "updated_at" = $3
         WHERE "id" = $1`,
        [topic.id, String(assignedFloor), now],
      );
    }

    if (assetIds.length > 0) {
      await bindAssetLinks(client, {
        assetIds,
        ownerId: actorId,
        kind: "comment",
        resourceId: commentId,
        slot: "body",
      });
    }

    if (params.input.draftId && params.input.draftVersion !== undefined) {
      await client.query(
        `DELETE FROM "drafts" WHERE "id" = $1 AND "user_id" = $2 AND "version" = $3`,
        [params.input.draftId, actorId, String(params.input.draftVersion)],
      );
    }

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'comment.published', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `comment.published:${commentId}:v${version}`,
        commentId,
        JSON.stringify({
          topicId: topic.id,
          commentId,
          authorId: actorId,
          floor: assignedFloor,
          parentId: params.input.parentId ?? null,
        }),
        now,
      ],
    );

    // 站内互动通知与可选邮件（@提及 > 回复 > 订阅，同 eventKey 优先级去重）
    const actorNameRes = await client.query<{ display_name: string }>(
      `SELECT "display_name" FROM "users" WHERE "id" = $1`,
      [actorId],
    );
    await dispatchCommentNotifications(client, {
      topicId: topic.id,
      topicTitle: topic.title,
      topicAuthorId: topic.author_id,
      commentId,
      commentAuthorId: actorId,
      commentAuthorName: actorNameRes.rows[0]?.display_name ?? "成员",
      parentAuthorId,
      bodyMd,
      floor: assignedFloor,
      page: Math.max(1, Math.ceil(assignedFloor / repliesPerPage)),
      appUrl: params.appUrl,
    });

    await client.query("COMMIT");
    return {
      id: commentId,
      version,
      status: "published",
      floor: assignedFloor,
      location: buildFloorLocation(topic.id, assignedFloor),
      ...(participation ? { participation } : {}),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 审核通过待审回复：原子锁主题行并在此刻首次分配楼号（待审通过才取号）。
 */
export async function publishPendingComment(params: {
  commentId: string;
  now?: Date;
  appUrl?: string;
}): Promise<ReplyWriteDto> {
  const now = params.now ?? new Date();
  const pubCommunityCfg = await getEffectiveRuntimeSection("community");
  const pubPageSize = pubCommunityCfg.repliesPerPage ?? REPLIES_PER_PAGE;
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const lookup = await client.query<{ topic_id: string }>(
      `SELECT "topic_id"::text FROM "comments" WHERE "id" = $1`,
      [params.commentId],
    );
    const topicId = lookup.rows[0]?.topic_id;
    if (!topicId) {
      throw new AppError("NOT_FOUND", { message: "回复不存在" });
    }

    // 固定顺序：先锁主题行，再锁回复行
    const topicRes = await client.query<{ id: string; title: string; author_id: string; status: string }>(
      `SELECT "id"::text, "title", "author_id"::text, "status" FROM "topics" WHERE "id" = $1 FOR UPDATE`,
      [topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "所属主题不存在" });
    }

    const cmRes = await client.query<{
      id: string;
      author_id: string;
      status: string;
      floor: string | null;
      version: string;
      body_md: string;
      parent_id: string | null;
      demoted: boolean;
      activity_phrase: boolean;
    }>(
      `SELECT "id"::text, "author_id"::text, "status", "floor"::text, "version"::text,
              "body_md", "parent_id"::text, "demoted", "activity_phrase"
       FROM "comments"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.commentId],
    );
    const cm = cmRes.rows[0];
    if (!cm || cm.status !== "pending_review") {
      throw new AppError("VERSION_CONFLICT", { message: "该回复不处于待审状态" });
    }

    const floorRes = await client.query<{ last_floor: string }>(
      `UPDATE "topics"
       SET "last_floor" = "last_floor" + 1
       WHERE "id" = $1
       RETURNING "last_floor"::text`,
      [topicId],
    );
    const assignedFloor = Number(floorRes.rows[0]!.last_floor);
    const nextVersion = Number(cm.version) + 1;

    // 审核放行时重新渲染正文并写入 outbound_links，将占位 token 回填为真实 /jump/{ref}，并强制楼层锚点隔离
    const rendered = await renderMarkdown(cm.body_md, {
      appUrl: params.appUrl,
      isPreview: false,
      scopePrefix: `c-${cm.id}`,
    });
    let finalBodyHtml = rendered.html;
    if (rendered.outboundLinks.length > 0) {
      const jumpMap = await createOutboundLinks(client, {
        sourceType: "comment",
        sourceId: cm.id,
        sourceVersion: nextVersion,
        links: rendered.outboundLinks,
      });
      finalBodyHtml = applyOutboundJumpMap(finalBodyHtml, jumpMap);
    }
    finalBodyHtml = ensureHtmlAnchorScope(finalBodyHtml, `c-${cm.id}`);

    await client.query(
      `UPDATE "comments"
       SET "status" = 'published',
           "floor" = $2,
           "body_html" = $3,
           "render_version" = $6,
           "published_at" = $4,
           "version" = $5,
           "updated_at" = $4
       WHERE "id" = $1`,
      [cm.id, String(assignedFloor), finalBodyHtml, now, String(nextVersion), RENDER_VERSION],
    );

    if (cm.demoted || cm.activity_phrase) {
      await client.query(
        `UPDATE "topics"
         SET "reply_count" = "reply_count" + 1,
             "last_visible_floor" = GREATEST(COALESCE("last_visible_floor", 0), $2),
             "updated_at" = $3
         WHERE "id" = $1`,
        [topicId, String(assignedFloor), now],
      );
    } else {
      await client.query(
        `UPDATE "topics"
         SET "reply_count" = "reply_count" + 1,
             "last_visible_floor" = GREATEST(COALESCE("last_visible_floor", 0), $2),
             "last_bump_at" = $3,
             "updated_at" = $3
         WHERE "id" = $1`,
        [topicId, String(assignedFloor), now],
      );
    }

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'comment.published', $2, $3, $4::jsonb, 'pending', 0, $5)`,
      [
        `comment.published:${cm.id}:v${nextVersion}`,
        cm.id,
        String(nextVersion),
        JSON.stringify({
          topicId,
          commentId: cm.id,
          authorId: cm.author_id,
          floor: assignedFloor,
          parentId: cm.parent_id,
        }),
        now,
      ],
    );

    // 审核通过时结算待审评论参抽意图（锁序已在主题 → 活动 → 用户 → 意图 → 报名内保持）
    await settlePendingCommentEntryOnPublish(client, {
      topicId,
      commentId: cm.id,
      commentVersion: nextVersion,
      commentAuthorId: cm.author_id,
      bodyMd: cm.body_md,
      assignedFloor,
      now,
    });

    // 审核通过后补发互动通知与可选邮件（避免同一 PoolClient 并发 query 触发 pg 弃用告警，RC2-OPS-06）
    const cmAuthorRes = await client.query<{ display_name: string }>(
      `SELECT "display_name" FROM "users" WHERE "id" = $1`,
      [cm.author_id],
    );
    const parentAuthorRes = cm.parent_id
      ? await client.query<{ author_id: string }>(
          `SELECT "author_id"::text FROM "comments" WHERE "id" = $1`,
          [cm.parent_id],
        )
      : { rows: [] as Array<{ author_id: string }> };
    await dispatchCommentNotifications(client, {
      topicId,
      topicTitle: topic.title,
      topicAuthorId: topic.author_id,
      commentId: cm.id,
      commentAuthorId: cm.author_id,
      commentAuthorName: cmAuthorRes.rows[0]?.display_name ?? "成员",
      parentAuthorId: parentAuthorRes.rows[0]?.author_id ?? null,
      bodyMd: cm.body_md,
      floor: assignedFloor,
      page: Math.max(1, Math.ceil(assignedFloor / pubPageSize)),
      appUrl: params.appUrl,
    });

    await client.query("COMMIT");
    return {
      id: cm.id,
      version: nextVersion,
      status: "published",
      floor: assignedFloor,
      location: buildFloorLocation(topicId, assignedFloor),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface CommentHighlightSummary {
  id: string;
  floor: number;
  authorDisplayName: string;
  excerpt: string;
  location: string;
  hotScore?: number;
}

export interface TopicCommentsWithSummaryResult {
  items: Array<CommentDto | { floor: number; status: "withdrawn" | "removed" | "hidden" | "deleted" }>;
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
  floorRange: { start: number; end: number };
  highlights: {
    accepted: CommentHighlightSummary | null;
    recommended: CommentHighlightSummary | null;
    hot: CommentHighlightSummary[];
  };
  opNavigation: {
    prevOpPage: number | null;
    nextOpPage: number | null;
  } | null;
}

function makeExcerpt(bodyHtml: string): string {
  return bodyHtml
    .replace(/<blockquote\b[^>]*class="[^"]*\bof-code-cite-ref\b[^"]*"[^>]*>[\s\S]*?<\/blockquote>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

/**
 * 按固定楼号区间 `30(p-1)+1 .. 30p` 分页读取回复（含前置摘要与只看楼主导航）。
 */
export async function listTopicCommentsWithSummary(params: {
  topicId: string;
  page?: number;
  onlyOp?: 0 | 1;
  viewer: AuthActor;
  client?: DbQueryable;
}): Promise<TopicCommentsWithSummaryResult> {
  const page = params.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > 10_000) {
    throw new AppError("VALIDATION_ERROR", { message: "页码必须为正整数" });
  }
  const onlyOp = params.onlyOp === 1 ? 1 : 0;
  const db = params.client ?? getAppPool();

  const topicRes = await db.query<{
    id: string;
    author_id: string;
    category_id: string;
    status: string;
    cat_status: string;
    last_floor: string;
    accepted_id: string | null;
    recommended_id: string | null;
  }>(
    `SELECT t."id"::text, t."author_id"::text, t."category_id"::text, t."status",
            c."status" AS cat_status, t."last_floor"::text,
            t."accepted_id"::text, t."recommended_id"::text
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE t."id" = $1`,
    [params.topicId],
  );
  const topic = topicRes.rows[0];
  if (!topic) {
    throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
  }

  const isPublic = topic.status === "published" && topic.cat_status === "active";
  if (!isPublic) {
    const decision = await authorize(
      params.viewer,
      "topic:read",
      { isPublic: false, authorId: topic.author_id, categoryId: topic.category_id },
      { client: db },
    );
    if (!decision.allowed) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
  }

  const communityCfg = await getEffectiveRuntimeSection("community");
  const repliesPerPage = communityCfg.repliesPerPage ?? REPLIES_PER_PAGE;
  const hotThreshold = communityCfg.hotThreshold ?? HOT_SCORE_THRESHOLD;
  const hotLimit = communityCfg.hotLimit ?? HOT_COMMENT_LIMIT;

  const lastFloor = Number(topic.last_floor);
  const totalPages = Math.max(1, Math.ceil(lastFloor / repliesPerPage));
  const startFloor = repliesPerPage * (page - 1) + 1;
  const endFloor = repliesPerPage * page;

  const queryParams: unknown[] = [topic.id, String(startFloor), String(endFloor)];
  let extraWhere = "";
  if (onlyOp === 1) {
    extraWhere = ` AND cm."author_id" = $4`;
    queryParams.push(topic.author_id);
  }

  const rowsRes = await db.query<{
    id: string;
    topic_id: string;
    floor: string;
    parent_id: string | null;
    body_html: string;
    body_md: string;
    status: string;
    version: string;
    collapsed: boolean;
    ai_assisted: boolean;
    activity_phrase: boolean;
    likes: string;
    dislikes: string;
    created_at: Date;
    author_id: string;
    author_username: string;
    author_display_name: string;
    author_avatar_id: string | null;
  }>(
    `SELECT
       cm."id"::text, cm."topic_id"::text, cm."floor"::text, cm."parent_id"::text,
       cm."body_html", cm."body_md", cm."status", cm."version"::text,
       cm."collapsed", cm."ai_assisted", cm."activity_phrase",
       cm."likes"::text, cm."dislikes"::text, cm."created_at",
       u."id"::text AS author_id, u."username" AS author_username,
       u."display_name" AS author_display_name, u."avatar_id"::text AS author_avatar_id
     FROM "comments" cm
     INNER JOIN "users" u ON u."id" = cm."author_id"
     WHERE cm."topic_id" = $1
       AND cm."floor" IS NOT NULL
       AND cm."floor" BETWEEN $2 AND $3
       AND cm."status" <> 'pending_review'${extraWhere}
     ORDER BY cm."floor" ASC`,
    queryParams,
  );

  const items: TopicCommentsWithSummaryResult["items"] = rowsRes.rows.map((r) => {
    const floorNum = Number(r.floor);
    if (r.status === "withdrawn" || r.status === "removed" || r.status === "hidden" || r.status === "deleted") {
      return {
        floor: floorNum,
        status: r.status,
      };
    }
    return {
      id: r.id,
      topicId: r.topic_id,
      floor: floorNum,
      parentId: r.parent_id,
      author: {
        id: r.author_id,
        username: r.author_username,
        displayName: r.author_display_name,
        avatarUrl: r.author_avatar_id ? `/api/uploads/${r.author_avatar_id}` : null,
        isOp: r.author_id === topic.author_id,
      },
      bodyHtml: r.body_html,
      bodyMd: r.body_md,
      status: "published" as const,
      version: Number(r.version),
      collapsed: r.collapsed,
      aiAssisted: r.ai_assisted,
      activityPhrase: r.activity_phrase,
      likes: Number(r.likes),
      dislikes: Number(r.dislikes),
      createdAt: r.created_at.toISOString(),
    };
  });

  const publishedItemIndices: number[] = [];
  const publishedHtmlBatch: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!;
    if (it.status === "published" && "bodyHtml" in it && typeof it.bodyHtml === "string") {
      publishedItemIndices.push(i);
      publishedHtmlBatch.push(it.bodyHtml);
    }
  }
  if (publishedHtmlBatch.length > 0) {
    const hydratedList = await hydrateCodeCitationsBatch(publishedHtmlBatch, {
      topicId: topic.id,
      viewerId: params.viewer.id,
      viewerRole: params.viewer.role,
      db,
    });
    for (let k = 0; k < publishedItemIndices.length; k += 1) {
      const idx = publishedItemIndices[k]!;
      const it = items[idx]!;
      if (it.status === "published" && "bodyHtml" in it) {
        it.bodyHtml = hydratedList[k] ?? it.bodyHtml;
      }
    }
  }

  // 第 1 页且非只看楼主时计算前置摘要（已采纳 -> 楼主推荐 -> 热评）
  let accepted: CommentHighlightSummary | null = null;
  let recommended: CommentHighlightSummary | null = null;
  const hot: CommentHighlightSummary[] = [];

  if (page === 1 && onlyOp === 0) {
    const summaryIds = [topic.accepted_id, topic.recommended_id].filter((x): x is string => Boolean(x));
    if (summaryIds.length > 0) {
      const sRes = await db.query<{
        id: string;
        floor: string;
        body_html: string;
        author_display_name: string;
        status: string;
        collapsed: boolean;
        demoted: boolean;
        activity_phrase: boolean;
      }>(
        `SELECT cm."id"::text, cm."floor"::text, cm."body_html", u."display_name" AS author_display_name,
                cm."status", cm."collapsed", cm."demoted", cm."activity_phrase"
         FROM "comments" cm
         INNER JOIN "users" u ON u."id" = cm."author_id"
         WHERE cm."id" = ANY($1::bigint[])
           AND cm."topic_id" = $2
           AND cm."status" = 'published'
           AND NOT cm."collapsed"
           AND NOT cm."demoted"
           AND NOT cm."activity_phrase"
           AND cm."floor" IS NOT NULL`,
        [summaryIds, topic.id],
      );
      for (const row of sRes.rows) {
        const floorNum = Number(row.floor);
        const entry: CommentHighlightSummary = {
          id: row.id,
          floor: floorNum,
          authorDisplayName: row.author_display_name,
          excerpt: makeExcerpt(row.body_html),
          location: buildFloorLocation(topic.id, floorNum),
        };
        if (row.id === topic.accepted_id) {
          accepted = entry;
        } else if (row.id === topic.recommended_id && row.id !== topic.accepted_id) {
          recommended = entry;
        }
      }
    }

    const hotExcludeIds = [topic.accepted_id].filter((x): x is string => Boolean(x));
    const hotRes = await db.query<{
      id: string;
      floor: string;
      body_html: string;
      author_display_name: string;
      hot_score: string;
    }>(
      `SELECT cm."id"::text, cm."floor"::text, cm."body_html",
              u."display_name" AS author_display_name,
              cm."hot_score"::text
       FROM "comments" cm
       INNER JOIN "users" u ON u."id" = cm."author_id"
       WHERE cm."topic_id" = $1
         AND cm."status" = 'published'
         AND NOT cm."collapsed"
         AND NOT cm."demoted"
         AND NOT cm."activity_phrase"
         AND cm."floor" IS NOT NULL
         AND cm."hot_score" >= $2
         ${hotExcludeIds.length > 0 ? `AND cm."id" <> ALL($3::bigint[])` : ""}
       ORDER BY cm."hot_score" DESC, cm."floor" ASC
       LIMIT ${hotLimit}`,
      hotExcludeIds.length > 0
        ? [topic.id, hotThreshold, hotExcludeIds]
        : [topic.id, hotThreshold],
    );
    for (const row of hotRes.rows) {
      const floorNum = Number(row.floor);
      hot.push({
        id: row.id,
        floor: floorNum,
        authorDisplayName: row.author_display_name,
        excerpt: makeExcerpt(row.body_html),
        location: buildFloorLocation(topic.id, floorNum),
        hotScore: Number(row.hot_score),
      });
    }
  }

  // 只看楼主空页导航（给出上/下有楼主发言的页码）
  let opNavigation: TopicCommentsWithSummaryResult["opNavigation"] = null;
  if (onlyOp === 1) {
    const [prevRes, nextRes] = await Promise.all([
      db.query<{ max_floor: string | null }>(
        `SELECT max("floor")::text AS max_floor
         FROM "comments"
         WHERE "topic_id" = $1 AND "author_id" = $2 AND "status" = 'published' AND "floor" < $3`,
        [topic.id, topic.author_id, String(startFloor)],
      ),
      db.query<{ min_floor: string | null }>(
        `SELECT min("floor")::text AS min_floor
         FROM "comments"
         WHERE "topic_id" = $1 AND "author_id" = $2 AND "status" = 'published' AND "floor" > $3`,
        [topic.id, topic.author_id, String(endFloor)],
      ),
    ]);
    opNavigation = {
      prevOpPage: prevRes.rows[0]?.max_floor ? floorToPage(Number(prevRes.rows[0].max_floor)) : null,
      nextOpPage: nextRes.rows[0]?.min_floor ? floorToPage(Number(nextRes.rows[0].min_floor)) : null,
    };
  }

  return {
    items,
    page,
    pageSize: repliesPerPage,
    hasMore: page < totalPages,
    total: lastFloor,
    floorRange: { start: startFloor, end: endFloor },
    highlights: { accepted, recommended, hot },
    opNavigation,
  };
}

/**
 * 单楼查看（严格复核父主题与回复可见性，用于 #楼号 引用预览与单楼 API）。
 */
export async function getCommentById(params: {
  commentId: string;
  viewer: AuthActor;
  client?: DbQueryable;
}): Promise<CommentDto> {
  const db = params.client ?? getAppPool();
  const res = await db.query<{
    id: string;
    topic_id: string;
    topic_author_id: string;
    topic_category_id: string;
    topic_status: string;
    cat_status: string;
    floor: string | null;
    parent_id: string | null;
    body_html: string;
    body_md: string;
    status: string;
    version: string;
    collapsed: boolean;
    ai_assisted: boolean;
    activity_phrase: boolean;
    likes: string;
    dislikes: string;
    created_at: Date;
    author_id: string;
    author_username: string;
    author_display_name: string;
    author_avatar_id: string | null;
  }>(
    `SELECT
       cm."id"::text, cm."topic_id"::text,
       t."author_id"::text AS topic_author_id, t."category_id"::text AS topic_category_id,
       t."status" AS topic_status, c."status" AS cat_status,
       cm."floor"::text, cm."parent_id"::text, cm."body_html", cm."body_md",
       cm."status", cm."version"::text, cm."collapsed", cm."ai_assisted", cm."activity_phrase",
       cm."likes"::text, cm."dislikes"::text, cm."created_at",
       u."id"::text AS author_id, u."username" AS author_username,
       u."display_name" AS author_display_name, u."avatar_id"::text AS author_avatar_id
     FROM "comments" cm
     INNER JOIN "topics" t ON t."id" = cm."topic_id"
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = cm."author_id"
     WHERE cm."id" = $1`,
    [params.commentId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("NOT_FOUND", { message: "回复不存在或不可见" });
  }

  const isPublic =
    row.status === "published" &&
    row.topic_status === "published" &&
    row.cat_status === "active";

  if (!isPublic) {
    const decision = await authorize(
      params.viewer,
      "topic:read",
      {
        isPublic: false,
        authorId: row.author_id,
        categoryId: row.topic_category_id,
      },
      { client: db },
    );
    if (!decision.allowed) {
      throw new AppError("NOT_FOUND", { message: "回复不存在或不可见" });
    }
  }

  const mappedStatus =
    row.status === "removed" ? "withdrawn" : row.status;

  const hydratedBodyHtml = await hydrateCodeCitationsInHtml(row.body_html, {
    topicId: row.topic_id,
    viewerId: params.viewer.id,
    viewerRole: params.viewer.role,
    db,
  });

  return {
    id: row.id,
    topicId: row.topic_id,
    floor: row.floor ? Number(row.floor) : null,
    parentId: row.parent_id,
    author: {
      id: row.author_id,
      username: row.author_username,
      displayName: row.author_display_name,
      avatarUrl: row.author_avatar_id ? `/api/uploads/${row.author_avatar_id}` : null,
      isOp: row.author_id === row.topic_author_id,
    },
    bodyHtml: hydratedBodyHtml,
    bodyMd: row.body_md,
    status: mappedStatus as CommentDto["status"],
    version: Number(row.version),
    collapsed: row.collapsed,
    aiAssisted: row.ai_assisted,
    activityPhrase: row.activity_phrase,
    likes: Number(row.likes),
    dislikes: Number(row.dislikes),
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * 编辑回复（作者本人，不改变楼号、不顶帖）。
 */
export async function updateComment(params: {
  actor: AuthActor;
  commentId: string;
  body: string;
  aiAssisted?: boolean;
  assetIds?: string[];
  ifMatchHeader: string | null | undefined;
  now?: Date;
  appUrl?: string;
}): Promise<{ id: string; version: number; status: string; floor?: number; location?: string }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const bodyMd = validateCommentBody(params.body);
  if (params.assetIds && params.assetIds.length > MAX_COMMENT_IMAGES) {
    throw new AppError("VALIDATION_ERROR", {
      message: `每条回复最多引用 ${MAX_COMMENT_IMAGES} 张图片`,
    });
  }
  const now = params.now ?? new Date();
  const rendered = await renderMarkdown(bodyMd, {
    appUrl: params.appUrl,
    isPreview: false,
    scopePrefix: `c-${params.commentId}`,
  });

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const lookup = await client.query<{ topic_id: string }>(
      `SELECT "topic_id"::text FROM "comments" WHERE "id" = $1`,
      [params.commentId],
    );
    const topicId = lookup.rows[0]?.topic_id;
    if (!topicId) {
      throw new AppError("NOT_FOUND", { message: "回复不存在或不可见" });
    }

    const topicRes = await client.query<{ id: string; locked: boolean; status: string }>(
      `SELECT "id"::text, "locked", "status" FROM "topics" WHERE "id" = $1 FOR UPDATE`,
      [topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic || topic.locked) {
      throw new AppError("FORBIDDEN", { message: "主题已锁定，无法编辑回复" });
    }

    const cmRes = await client.query<{
      id: string;
      author_id: string;
      body_md: string;
      status: string;
      version: string;
      floor: string | null;
      ai_assisted: boolean;
    }>(
      `SELECT "id"::text, "author_id"::text, "body_md", "status", "version"::text, "floor"::text, "ai_assisted"
       FROM "comments"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.commentId],
    );
    const cm = cmRes.rows[0];
    if (!cm) {
      throw new AppError("NOT_FOUND", { message: "回复不存在" });
    }
    if (cm.author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅作者本人可编辑回复" });
    }
    if (cm.status !== "published" && cm.status !== "pending_review") {
      throw new AppError("FORBIDDEN", { message: "当前回复状态不允许编辑" });
    }

    const currentVersion = Number(cm.version);
    assertIfMatch(params.ifMatchHeader, currentVersion);

    await client.query(
      `INSERT INTO "revisions"
         ("topic_id", "comment_id", "author_id", "base_version", "snapshot", "status", "created_at", "updated_at")
       VALUES (NULL, $1, $2, $3, $4::jsonb, 'applied', $5, $5)`,
      [
        cm.id,
        params.actor.id,
        String(currentVersion),
        JSON.stringify({ bodyMd: cm.body_md, aiAssisted: cm.ai_assisted }),
        now,
      ],
    );

    const nextVersion = currentVersion + 1;
    await revokeOutboundLinks(client, { sourceType: "comment", sourceId: cm.id });
    let nextBodyHtml = rendered.html;
    if (rendered.outboundLinks.length > 0) {
      const jumpMap = await createOutboundLinks(client, {
        sourceType: "comment",
        sourceId: cm.id,
        sourceVersion: nextVersion,
        links: rendered.outboundLinks,
      });
      nextBodyHtml = applyOutboundJumpMap(nextBodyHtml, jumpMap);
    }
    nextBodyHtml = ensureHtmlAnchorScope(nextBodyHtml, `c-${cm.id}`);

    await client.query(
      `UPDATE "comments"
       SET "body_md" = $2,
           "body_html" = $3,
           "render_version" = $7,
           "ai_assisted" = $4,
           "version" = $5,
           "updated_at" = $6
       WHERE "id" = $1`,
      [cm.id, bodyMd, nextBodyHtml, params.aiAssisted ?? cm.ai_assisted, String(nextVersion), now, RENDER_VERSION],
    );

    if (params.assetIds !== undefined) {
      await bindAssetLinks(client, {
        assetIds: params.assetIds,
        ownerId: params.actor.id,
        kind: "comment",
        resourceId: cm.id,
        slot: "body",
        replaceExisting: true,
      });
    }

    // 评论编辑后复核未冻结活动资格（绝不为旧楼触发首次报名）
    await onCommentEditedForGiveaway(client, {
      commentId: cm.id,
      newVersion: nextVersion,
      newBodyMd: bodyMd,
      now,
    });

    await client.query("COMMIT");
    const floorNum = cm.floor ? Number(cm.floor) : undefined;
    return {
      id: cm.id,
      version: nextVersion,
      status: cm.status,
      ...(floorNum !== undefined ? { floor: floorNum, location: buildFloorLocation(topicId, floorNum) } : {}),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 撤回回复：保留楼号不回收，重算 last_visible_floor/reply_count，若被采纳/推荐则自动清空。
 */
export async function withdrawComment(params: {
  actor: AuthActor;
  commentId: string;
  now?: Date;
}): Promise<{ ok: boolean }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const lookup = await client.query<{ topic_id: string }>(
      `SELECT "topic_id"::text FROM "comments" WHERE "id" = $1`,
      [params.commentId],
    );
    const topicId = lookup.rows[0]?.topic_id;
    if (!topicId) {
      throw new AppError("NOT_FOUND", { message: "回复不存在" });
    }

    const topicRes = await client.query<{ id: string; category_id: string }>(
      `SELECT "id"::text, "category_id"::text FROM "topics" WHERE "id" = $1 FOR UPDATE`,
      [topicId],
    );
    const topic = topicRes.rows[0]!;

    const cmRes = await client.query<{ id: string; author_id: string; status: string }>(
      `SELECT "id"::text, "author_id"::text, "status" FROM "comments" WHERE "id" = $1 FOR UPDATE`,
      [params.commentId],
    );
    const cm = cmRes.rows[0];
    if (!cm || cm.status === "withdrawn" || cm.status === "deleted") {
      throw new AppError("NOT_FOUND", { message: "回复不存在或已撤回" });
    }

    if (cm.author_id !== params.actor.id) {
      await assertAuthorized(
        params.actor,
        "mod:resolve",
        { categoryId: topic.category_id, authorId: cm.author_id },
        { client, now },
      );
    }

    await client.query(
      `UPDATE "comments"
       SET "status" = 'withdrawn',
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [cm.id, now],
    );

    await clearAcceptanceIfMatches(client, {
      topicId: topic.id,
      commentId: cm.id,
      reason: "comment_withdrawn",
      now,
    });
    await recomputeTopicCounters(client, topic.id);
    await revokeOutboundLinks(client, { sourceType: "comment", sourceId: cm.id });

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'comment.withdrawn', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `comment.withdrawn:${cm.id}:${now.getTime()}`,
        cm.id,
        JSON.stringify({ topicId: topic.id, commentId: cm.id, actorId: params.actor.id }),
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
 * 隐藏或折叠回复（联动清空采纳/推荐并重算末回）。
 */
export async function moderateCommentVisibility(params: {
  commentId: string;
  action: "hide" | "fold";
  reason?: string;
  now?: Date;
}): Promise<{ clearedAccepted: boolean; clearedRecommended: boolean }> {
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");

    const lookup = await client.query<{ topic_id: string }>(
      `SELECT "topic_id"::text FROM "comments" WHERE "id" = $1`,
      [params.commentId],
    );
    const topicId = lookup.rows[0]?.topic_id;
    if (!topicId) {
      throw new AppError("NOT_FOUND", { message: "回复不存在" });
    }

    await client.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [topicId]);
    await client.query(`SELECT "id" FROM "comments" WHERE "id" = $1 FOR UPDATE`, [params.commentId]);

    if (params.action === "hide") {
      await client.query(
        `UPDATE "comments"
         SET "status" = 'hidden', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1`,
        [params.commentId, now],
      );
    } else {
      await client.query(
        `UPDATE "comments"
         SET "collapsed" = true, "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1`,
        [params.commentId, now],
      );
    }

    const cleared = await clearAcceptanceIfMatches(client, {
      topicId,
      commentId: params.commentId,
      reason: params.reason ?? `comment_${params.action}`,
      now,
    });
    await recomputeTopicCounters(client, topicId);

    await client.query("COMMIT");
    return cleared;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
