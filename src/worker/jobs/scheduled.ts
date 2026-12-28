import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import { formatDayInTimeZone } from "../../modules/growth/rules";
import {
  processMaturedContributionEvents,
  type MaturedEventInput,
} from "../../modules/growth/service";
import { getSiteContextFallback } from "../../modules/identity/http-helpers";
import { enqueueMailJob } from "../../modules/mail/queue";
import {
  createUnsubscribeToken,
  isTemplateAllowedByPrefs,
} from "../../modules/mail/unsubscribe";
import { expireOverdueScopes } from "../../modules/moderators/scopes";

export interface ModeratorExpiryTickResult {
  skippedLocked: boolean;
  expiredCount: number;
  releasedCases: number;
}

/**
 * 周期作业 1：清理到期版主任期并释放未决案件租约（PG advisory lock 防多实例并发）。
 */
export async function runModeratorExpiryTick(
  pool: Pool,
  options: { now?: Date } = {},
): Promise<ModeratorExpiryTickResult> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:moderator_expiry_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return { skippedLocked: true, expiredCount: 0, releasedCases: 0 };
    }
    const now = options.now ?? new Date();
    const res = await expireOverdueScopes(now);
    return {
      skippedLocked: false,
      expiredCount: res.expiredCount,
      releasedCases: res.releasedCases,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:moderator_expiry_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

export interface GrowthMaturedTickResult {
  skippedLocked: boolean;
  scanned: number;
  settled: number;
  duplicates: number;
}

/**
 * 周期作业 2：扫描满 24h 且尚未入账的自然贡献事件（发布主题 / 有效点赞 / 被采纳回答），
 * 统一交给 processMaturedContributionEvents 结算成长 XP（PG advisory lock 防并发）。
 */
export async function runGrowthMaturedTick(
  pool: Pool,
  options: { now?: Date; lookbackDays?: number; batchSize?: number } = {},
): Promise<GrowthMaturedTickResult> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:growth_matured_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return { skippedLocked: true, scanned: 0, settled: 0, duplicates: 0 };
    }

    const now = options.now ?? new Date();
    const lookbackDays = Math.max(2, Math.min(90, options.lookbackDays ?? 7));
    const batchSize = Math.max(1, Math.min(200, options.batchSize ?? 100));
    const maturedCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const lookbackStart = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);

    const events: MaturedEventInput[] = [];

    // 1. 满 24h 公开主题（排除已降权与非活跃作者；与 topics.ts content.matured 共享 source_key='topic:<id>' 防重入账）
    const topicRes = await pool.query<{
      id: string;
      author_id: string;
      published_at: Date;
    }>(
      `SELECT t."id"::text, t."author_id"::text, t."published_at"
       FROM "topics" t
       INNER JOIN "users" u ON u."id" = t."author_id"
       WHERE t."status" IN ('published', 'locked')
         AND t."demoted" = false
         AND t."published_at" IS NOT NULL
         AND t."published_at" <= $1
         AND t."published_at" >= $2
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM "xp_entries" x
           WHERE x."user_id" = t."author_id"
             AND x."source_key" = 'topic:' || t."id"::text
         )
       ORDER BY t."published_at" ASC, t."id" ASC
       LIMIT $3`,
      [maturedCutoff, lookbackStart, batchSize],
    );
    for (const row of topicRes.rows) {
      const maturedAt = new Date(row.published_at.getTime() + 24 * 60 * 60 * 1000);
      events.push({
        userId: row.author_id,
        eventId: `topic:${row.id}`,
        kind: "topic",
        sourceKey: `topic:${row.id}`,
        maturedAt: maturedAt.getTime() > now.getTime() ? now : maturedAt,
        reason: "发布主题满 24h 结算",
      });
    }

    // 2. 满 24h 有效点赞（排除自赞与非公开/降权内容；与 wallet/service.ts 共享 source_key='like:<kind>:<resourceId>:u:<actorId>'）
    const voteRes = await pool.query<{
      id: string;
      kind: string;
      resource_id: string;
      voter_id: string;
      target_author_id: string;
      created_at: Date;
    }>(
      `SELECT v."id"::text,
              v."kind",
              v."resource_id"::text,
              v."user_id"::text AS voter_id,
              CASE WHEN v."kind" = 'topic' THEN t."author_id"::text ELSE c."author_id"::text END AS target_author_id,
              v."created_at"
       FROM "votes" v
       LEFT JOIN "topics" t
         ON v."kind" = 'topic'
        AND t."id" = v."resource_id"
        AND t."status" IN ('published', 'locked')
        AND t."demoted" = false
       LEFT JOIN "comments" c
         ON v."kind" = 'comment'
        AND c."id" = v."resource_id"
        AND c."status" = 'published'
        AND c."demoted" = false
       INNER JOIN "users" u
         ON u."id" = CASE WHEN v."kind" = 'topic' THEN t."author_id" ELSE c."author_id" END
       WHERE v."value" = 'up'
         AND v."created_at" <= $1
         AND v."created_at" >= $2
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
         AND v."user_id" <> u."id"
         AND NOT EXISTS (
           SELECT 1 FROM "xp_entries" x
           WHERE x."user_id" = u."id"
             AND x."source_key" = 'like:' || v."kind" || ':' || v."resource_id"::text || ':u:' || v."user_id"::text
         )
       ORDER BY v."created_at" ASC, v."id" ASC
       LIMIT $3`,
      [maturedCutoff, lookbackStart, batchSize],
    );
    for (const row of voteRes.rows) {
      if (!row.target_author_id) continue;
      const maturedAt = new Date(row.created_at.getTime() + 24 * 60 * 60 * 1000);
      events.push({
        userId: row.target_author_id,
        eventId: `like:${row.id}`,
        kind: "like",
        sourceKey: `like:${row.kind}:${row.resource_id}:u:${row.voter_id}`,
        maturedAt: maturedAt.getTime() > now.getTime() ? now : maturedAt,
        reason: "获得点赞满 24h 结算",
      });
    }

    // 3. 满 24h 被采纳回答（排除自采纳；与 topics.ts 共享 source_key='accepted:<topicId>:<commentId>'）
    const acceptedRes = await pool.query<{
      topic_id: string;
      comment_id: string;
      author_id: string;
      accepted_at: Date;
    }>(
      `SELECT t."id"::text AS topic_id,
              c."id"::text AS comment_id,
              c."author_id"::text,
              COALESCE(
                (SELECT o."created_at"
                 FROM "outbox" o
                 WHERE o."kind" = 'topic.answer_accepted'
                   AND o."aggregate_id" = t."id"
                 ORDER BY o."id" DESC
                 LIMIT 1),
                t."updated_at"
              ) AS accepted_at
       FROM "topics" t
       INNER JOIN "comments" c
         ON c."id" = t."accepted_id"
        AND c."status" = 'published'
       INNER JOIN "users" u ON u."id" = c."author_id"
       WHERE t."accepted_id" IS NOT NULL
         AND t."status" IN ('published', 'locked')
         AND c."author_id" <> t."author_id"
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM "xp_entries" x
           WHERE x."user_id" = c."author_id"
             AND x."source_key" = 'accepted:' || t."id"::text || ':' || c."id"::text
         )
       ORDER BY t."id" ASC
       LIMIT $1`,
      [batchSize],
    );
    for (const row of acceptedRes.rows) {
      if (row.accepted_at.getTime() > maturedCutoff.getTime()) continue;
      if (row.accepted_at.getTime() < lookbackStart.getTime()) continue;
      const maturedAt = new Date(row.accepted_at.getTime() + 24 * 60 * 60 * 1000);
      events.push({
        userId: row.author_id,
        eventId: `accepted:${row.topic_id}:${row.comment_id}`,
        kind: "accepted",
        sourceKey: `accepted:${row.topic_id}:${row.comment_id}`,
        maturedAt: maturedAt.getTime() > now.getTime() ? now : maturedAt,
        reason: "回答被采纳满 24h 结算",
      });
    }

    if (events.length === 0) {
      return { skippedLocked: false, scanned: 0, settled: 0, duplicates: 0 };
    }

    const results = await processMaturedContributionEvents(events);
    let settled = 0;
    let duplicates = 0;
    for (const r of results) {
      if (r.duplicate) duplicates += 1;
      else settled += 1;
    }

    return {
      skippedLocked: false,
      scanned: events.length,
      settled,
      duplicates,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:growth_matured_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

export interface DigestTickResult {
  skippedLocked: boolean;
  skippedHour: boolean;
  digestHour: number;
  localHour: number;
  localDay: string;
  enqueued: number;
  deduplicated: number;
}

function getLocalHour(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const raw = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  return raw === 24 ? 0 : raw;
}

async function readMailAndSiteSettings(pool: Pool): Promise<{
  digestHour: number;
  siteName: string;
  contactEmail: string;
  timezone: string;
  appUrl: string;
}> {
  const fallback = getSiteContextFallback();
  const res = await pool.query<{ config_key: string; value: unknown }>(
    `SELECT DISTINCT ON ("config_key") "config_key", "value"
     FROM "settings"
     WHERE "config_key" IN ('mail', 'site')
       AND "state" = 'published'
     ORDER BY "config_key", "revision" DESC, "id" DESC`,
  );

  let digestHour = 9;
  let siteName = fallback.siteName;
  let contactEmail = fallback.contactEmail;
  let timezone = fallback.timezone;

  for (const row of res.rows) {
    if (!row.value || typeof row.value !== "object" || Array.isArray(row.value)) continue;
    const obj = row.value as Record<string, unknown>;
    if (row.config_key === "mail") {
      const h = typeof obj.digestHour === "number" ? obj.digestHour : Number(obj.digestHour);
      if (Number.isInteger(h) && h >= 0 && h <= 23) {
        digestHour = h;
      }
    } else if (row.config_key === "site") {
      if (typeof obj.name === "string" && obj.name.trim()) siteName = obj.name.trim();
      if (typeof obj.contactEmail === "string" && obj.contactEmail.trim()) {
        contactEmail = obj.contactEmail.trim();
      }
      if (typeof obj.timezone === "string" && obj.timezone.trim()) {
        timezone = obj.timezone.trim();
      }
    }
  }

  return {
    digestHour,
    siteName,
    contactEmail,
    timezone,
    appUrl: fallback.appUrl,
  };
}

/**
 * 周期作业 3：每日汇总邮件调度（PG advisory lock 防并发）：
 * - 按 settings.mail.digestHour 与站点时区触发；
 * - 筛选活跃、已验证、未退订 digest 偏好的用户；
 * - 统计过去 24h 活跃精选主题与用户未读动态，幂等写入 mail_jobs(template='digest')。
 */
export async function runDigestMailTick(
  pool: Pool,
  options: { now?: Date; ignoreHour?: boolean; batchSize?: number } = {},
): Promise<DigestTickResult> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:digest_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return {
        skippedLocked: true,
        skippedHour: false,
        digestHour: 0,
        localHour: 0,
        localDay: "",
        enqueued: 0,
        deduplicated: 0,
      };
    }

    const now = options.now ?? new Date();
    const cfg = await readMailAndSiteSettings(pool);
    const localDay = formatDayInTimeZone(now, cfg.timezone);
    const localHour = getLocalHour(now, cfg.timezone);

    if (!options.ignoreHour && localHour !== cfg.digestHour) {
      return {
        skippedLocked: false,
        skippedHour: true,
        digestHour: cfg.digestHour,
        localHour,
        localDay,
        enqueued: 0,
        deduplicated: 0,
      };
    }

    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const featuredRes = await pool.query<{ featured_cnt: string; active_cnt: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE "featured" = true)::text AS featured_cnt,
         COUNT(*)::text AS active_cnt
       FROM "topics"
       WHERE "status" IN ('published', 'locked')
         AND "published_at" >= $1`,
      [since],
    );
    const featuredCount = Number(featuredRes.rows[0]?.featured_cnt ?? "0");
    const activeTopicCount = Number(featuredRes.rows[0]?.active_cnt ?? "0");
    const communityHighlightCount = featuredCount > 0 ? featuredCount : activeTopicCount;

    const batchSize = Math.max(1, Math.min(500, options.batchSize ?? 200));
    const usersRes = await pool.query<{
      id: string;
      email: string;
      mail_prefs: Record<string, unknown> | null;
      unread_cnt: string;
    }>(
      `SELECT u."id"::text,
              u."email",
              u."mail_prefs",
              (SELECT COUNT(*)::text
               FROM "notifications" n
               WHERE n."recipient_id" = u."id"
                 AND n."read_at" IS NULL
                 AND n."created_at" >= $1) AS unread_cnt
       FROM "users" u
       WHERE u."status" = 'active'
         AND u."deleted_at" IS NULL
         AND u."verified_at" IS NOT NULL
         AND u."email" IS NOT NULL
         AND (
           u."mail_prefs"->>'digest' IN ('daily', 'instant', 'true')
         )
       ORDER BY u."id" ASC
       LIMIT $2`,
      [since, batchSize],
    );

    const hasUnsubSecret = Boolean(
      (process.env.SESSION_PEPPER?.trim()?.length ?? 0) >= 16 ||
        (process.env.APP_ENCRYPTION_KEY?.trim()?.length ?? 0) >= 16,
    );

    let enqueued = 0;
    let deduplicated = 0;
    for (const user of usersRes.rows) {
      if (!isTemplateAllowedByPrefs("digest", user.mail_prefs)) {
        continue;
      }
      const unreadCount = Number(user.unread_cnt ?? "0");
      const totalCount = unreadCount > 0 ? unreadCount : communityHighlightCount;
      if (totalCount <= 0) {
        continue;
      }

      let listUnsubscribeUrl: string | undefined;
      if (hasUnsubSecret) {
        try {
          const token = createUnsubscribeToken({
            userId: user.id,
            category: "digest",
            nowMs: now.getTime(),
          });
          listUnsubscribeUrl = `${cfg.appUrl.replace(/\/+$/, "")}/api/mail/unsubscribe?token=${encodeURIComponent(token)}`;
        } catch (err) {
          logger.warn("digest.unsubscribe_token_failed", { userId: user.id, error: err });
        }
      }

      const res = await enqueueMailJob(pool, {
        eventKey: `mail:digest:${user.id}:${localDay}`,
        template: "digest",
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        nextAt: now,
        payload: {
          userId: user.id,
          to: user.email,
          template: "digest",
          variables: { count: String(totalCount) },
          siteName: cfg.siteName,
          contactEmail: cfg.contactEmail,
          appUrl: cfg.appUrl,
          timezone: cfg.timezone,
          preferencesUrl: `${cfg.appUrl.replace(/\/+$/, "")}/settings/notifications`,
          listUnsubscribeUrl,
        },
      });
      if (res.deduplicated) deduplicated += 1;
      else enqueued += 1;
    }

    return {
      skippedLocked: false,
      skippedHour: false,
      digestHour: cfg.digestHour,
      localHour,
      localDay,
      enqueued,
      deduplicated,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:digest_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}
