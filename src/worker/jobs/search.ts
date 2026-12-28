import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import {
  configureTopicIndex,
  createMeiliClient,
  deleteTopicFromIndex,
  getMeiliConfig,
  upsertTopicDocument,
} from "../../modules/search/meili";
import { isPublicTopicStatus, stripMarkdownToPlainText } from "../../modules/search/text";
import type { MeiliTopicDocument } from "../../modules/search/types";
import { getEventKindsForConsumer } from "./event-map";
import { findCategoryReviewerIds, insertNotificationIdempotent } from "./notifications";
import type { RegisteredConsumer, SearchSyncOptions, WorkerRuntimeDeps } from "./types";

const configuredIndexes = new Set<string>();

async function ensureIndexConfigured(
  host: string,
  apiKey: string,
  indexName: string,
): Promise<void> {
  const cacheKey = `${host}|${indexName}`;
  if (configuredIndexes.has(cacheKey)) return;
  const client = createMeiliClient(host, apiKey);
  try {
    await client.getRawIndex(indexName);
  } catch {
    const createTask = await client.createIndex(indexName, { primaryKey: "id" });
    await client.tasks.waitForTask(createTask.taskUid);
  }
  const index = client.index<MeiliTopicDocument>(indexName);
  await configureTopicIndex(index);
  configuredIndexes.add(cacheKey);
}

/** 仅供测试清理缓存 */
export function resetSearchIndexConfigCache(): void {
  configuredIndexes.clear();
}

interface VerifiedTopicForSearchRow {
  id: string;
  title: string;
  body_md: string;
  category_id: string;
  category_slug: string;
  category_name: string;
  author_username: string;
  author_display_name: string;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: string;
  status: string;
  category_status: string;
}

export interface SearchSyncOutcome {
  action: "upserted" | "deleted" | "skipped_unconfigured" | "skipped_invalid_id";
  topicId: string;
}

/**
 * 回 PG 核验单篇主题的公开状态，并同步至 Meilisearch（非公开或不存在则删除）。
 * 严禁将非公开内容写入搜索引擎。
 */
export async function syncTopicToSearch(
  pool: Pool,
  topicId: string,
  options?: SearchSyncOptions,
): Promise<SearchSyncOutcome> {
  if (!/^[1-9][0-9]*$/.test(topicId)) {
    return { action: "skipped_invalid_id", topicId };
  }

  const cfg = getMeiliConfig();
  const host = options?.host ?? cfg.url;
  const apiKey = options?.apiKey ?? cfg.indexKey;
  const indexName = options?.indexName ?? cfg.indexName;
  if (!host || !apiKey) {
    logger.warn("search.meili_unconfigured", { topicId });
    return { action: "skipped_unconfigured", topicId };
  }

  const res = await pool.query<VerifiedTopicForSearchRow>(
    `SELECT
       t."id"::text,
       t."title",
       t."body_md",
       t."category_id"::text,
       c."slug" AS category_slug,
       c."name" AS category_name,
       u."username" AS author_username,
       u."display_name" AS author_display_name,
       t."published_at",
       t."created_at",
       t."updated_at",
       t."version"::text,
       t."status",
       c."status" AS category_status
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE t."id" = $1
     LIMIT 1`,
    [topicId],
  );

  const row = res.rows[0];
  if (!row || !isPublicTopicStatus(row.status, row.category_status)) {
    await deleteTopicFromIndex(topicId, { host, apiKey, indexName });
    return { action: "deleted", topicId };
  }

  const tagRes = await pool.query<{ slug: string; name: string }>(
    `SELECT tg."slug", tg."name"
     FROM "topic_tags" tt
     INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
     WHERE tt."topic_id" = $1
       AND tg."status" = 'active'
     ORDER BY tt."id" ASC`,
    [topicId],
  );

  await ensureIndexConfigured(host, apiKey, indexName);

  const pubDate = row.published_at ?? row.created_at;
  const doc: MeiliTopicDocument = {
    id: row.id,
    title: row.title,
    bodyText: stripMarkdownToPlainText(row.body_md).slice(0, 20_000),
    categorySlug: row.category_slug,
    categoryName: row.category_name,
    tagSlugs: tagRes.rows.map((t) => t.slug),
    tagNames: tagRes.rows.map((t) => t.name),
    authorUsername: row.author_username,
    authorDisplayName: row.author_display_name,
    publishedAtMs: pubDate.getTime(),
    updatedAtMs: row.updated_at.getTime(),
    version: Number(row.version),
  };

  await upsertTopicDocument(doc, { host, apiKey, indexName });
  return { action: "upserted", topicId };
}

async function resolveTopicIdForEvent(
  pool: Pool,
  kind: string,
  payload: Record<string, unknown>,
  aggregateId: string,
): Promise<string | null> {
  if (typeof payload.topicId === "string" && /^[1-9][0-9]*$/.test(payload.topicId)) {
    return payload.topicId;
  }
  if (kind.startsWith("topic.") || kind === "content.changed" || kind === "content.removed") {
    if (/^[1-9][0-9]*$/.test(aggregateId)) return aggregateId;
  }
  if (kind.startsWith("comment.")) {
    const commentId =
      typeof payload.commentId === "string" && /^[1-9][0-9]*$/.test(payload.commentId)
        ? payload.commentId
        : aggregateId;
    if (/^[1-9][0-9]*$/.test(commentId)) {
      const res = await pool.query<{ topic_id: string }>(
        `SELECT "topic_id"::text FROM "comments" WHERE "id" = $1 LIMIT 1`,
        [commentId],
      );
      return res.rows[0]?.topic_id ?? null;
    }
  }
  return null;
}

/**
 * 构造真实 search outbox 消费者：
 * - 先回 PG 核验 PublicTopic，再决定同步到 Meilisearch 或删除；
 * - 待审修订/评论幂等通知版块版主与管理员，绝不将未审内容泄露进索引；
 * - 回答被采纳时幂等通知回答作者。
 */
export function createSearchConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("search");
  return {
    name: "search",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();
      const topicId = await resolveTopicIdForEvent(
        deps.pool,
        event.kind,
        event.payload,
        event.aggregateId,
      );

      if (
        event.kind === "comment.pending_review" ||
        event.kind === "topic.revision_submitted" ||
        event.kind === "topic.pending_review"
      ) {
        if (topicId) {
          const catRes = await deps.pool.query<{ category_id: string; title: string }>(
            `SELECT "category_id"::text, "title" FROM "topics" WHERE "id" = $1 LIMIT 1`,
            [topicId],
          );
          const topic = catRes.rows[0];
          const authorId =
            typeof event.payload.authorId === "string" ? event.payload.authorId : null;
          if (topic) {
            const reviewers = await findCategoryReviewerIds(
              deps.pool,
              topic.category_id,
              authorId,
            );
            for (const reviewerId of reviewers) {
              await insertNotificationIdempotent(deps.pool, {
                recipientId: reviewerId,
                eventKey: `${event.eventKey}:review:${reviewerId}`,
                kind: "moderation",
                target: {
                  title:
                    event.kind === "comment.pending_review"
                      ? "有新回复等待审核"
                      : event.kind === "topic.pending_review"
                        ? "有新主题等待审核"
                        : "有主题修订等待审核",
                  excerpt: `主题「${topic.title}」有待处理审核内容。`,
                  link: `/admin/cases`,
                  topicId,
                },
                now,
              });
            }
          }
        }
        return;
      }

      if (event.kind === "topic.answer_accepted") {
        const acceptedId =
          typeof event.payload.acceptedId === "string" ? event.payload.acceptedId : null;
        if (acceptedId && /^[1-9][0-9]*$/.test(acceptedId)) {
          const cmRes = await deps.pool.query<{ author_id: string; topic_title: string }>(
            `SELECT cm."author_id"::text, t."title" AS topic_title
             FROM "comments" cm
             INNER JOIN "topics" t ON t."id" = cm."topic_id"
             WHERE cm."id" = $1 LIMIT 1`,
            [acceptedId],
          );
          const cm = cmRes.rows[0];
          const actorId =
            typeof event.payload.actorId === "string" ? event.payload.actorId : null;
          if (cm && cm.author_id !== actorId) {
            await insertNotificationIdempotent(deps.pool, {
              recipientId: cm.author_id,
              eventKey: event.eventKey,
              kind: "community",
              target: {
                title: "您的回答已被采纳",
                excerpt: `您在主题「${cm.topic_title}」中的回复被设为最佳答案。`,
                link: topicId ? `/t/${topicId}` : "/",
                topicId,
                commentId: acceptedId,
              },
              now,
            });
          }
        }
      }

      if (!topicId) {
        logger.warn("search.missing_topic_id", {
          eventId: event.id,
          kind: event.kind,
          aggregateId: event.aggregateId,
        });
        return;
      }

      const outcome = await syncTopicToSearch(deps.pool, topicId, deps.search);
      logger.info("search.topic_synced", {
        eventId: event.id,
        kind: event.kind,
        topicId,
        action: outcome.action,
      });
    },
  };
}
