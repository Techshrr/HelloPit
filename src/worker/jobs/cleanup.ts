import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import { purgeExpiredFulfilmentContacts } from "../../modules/giveaway-ops/fulfilment";
import { cleanupOrphanAssets } from "../../modules/media/service";
import type { StorageAdapter } from "../../modules/media/storage";
import { getEventKindsForConsumer } from "./event-map";
import {
  findActiveAdminUserIds,
  findCategoryReviewerIds,
  insertNotificationIdempotent,
} from "./notifications";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

export interface CleanupTickResult {
  skippedLocked?: boolean;
  orphanAssetsDeleted: number;
  fulfilmentContactsPurged: number;
  expiredDraftsDeleted: number;
  expiredTempOutboundDeleted: number;
  expiredChallengesDeleted: number;
  expiredPendingSignupsDeleted: number;
  expiredIdempotencyDeleted: number;
  expiredRateWindowsDeleted: number;
  expiredSessionsDeleted: number;
}

/**
 * 定时清理循环（并发安全）：
 * 1. 孤儿上传资产 24h 清理；
 * 2. 已结案无争议 30 日实物地址清理；
 * 3. 过期草稿、临时外链引用（legacy）、认证挑战、待注册、幂等键、限流窗口与过期会话清理。
 */
export async function runCleanupSchedulerTick(
  pool: Pool,
  options: { now?: Date; storage?: StorageAdapter } = {},
): Promise<CleanupTickResult> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:cleanup_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return {
        skippedLocked: true,
        orphanAssetsDeleted: 0,
        fulfilmentContactsPurged: 0,
        expiredDraftsDeleted: 0,
        expiredTempOutboundDeleted: 0,
        expiredChallengesDeleted: 0,
        expiredPendingSignupsDeleted: 0,
        expiredIdempotencyDeleted: 0,
        expiredRateWindowsDeleted: 0,
        expiredSessionsDeleted: 0,
      };
    }

    const now = options.now ?? new Date();

    const [
      orphans,
      purgedContacts,
      draftsRes,
      outboundRes,
      challengesRes,
      pendingRes,
      idemRes,
      rateRes,
      sessionsRes,
    ] = await Promise.all([
      cleanupOrphanAssets({ now, storage: options.storage }).catch((err: unknown) => {
        logger.warn("cleanup.orphan_assets_failed", { error: err });
        return { deletedCount: 0 };
      }),
      purgeExpiredFulfilmentContacts({ now }).catch((err: unknown) => {
        logger.warn("cleanup.fulfilment_contacts_failed", { error: err });
        return { purgedCount: 0 };
      }),
      pool.query(`DELETE FROM "drafts" WHERE "expires_at" <= $1`, [now]),
      pool.query(
        `DELETE FROM "outbound_links"
         WHERE "source_type" = 'legacy'
           AND "expires_at" IS NOT NULL
           AND "expires_at" <= $1`,
        [now],
      ),
      pool.query(`DELETE FROM "auth_challenges" WHERE "expires_at" <= $1`, [now]),
      pool.query(`DELETE FROM "pending_signups" WHERE "expires_at" <= $1`, [now]),
      pool.query(`DELETE FROM "idempotency" WHERE "expires_at" <= $1`, [now]),
      pool.query(`DELETE FROM "rate_windows" WHERE "expires_at" <= $1`, [now]),
      pool.query(`DELETE FROM "user_sessions" WHERE "expires_at" <= $1`, [now]),
    ]);

    return {
      orphanAssetsDeleted: orphans.deletedCount,
      fulfilmentContactsPurged: purgedContacts.purgedCount,
      expiredDraftsDeleted: draftsRes.rowCount ?? 0,
      expiredTempOutboundDeleted: outboundRes.rowCount ?? 0,
      expiredChallengesDeleted: challengesRes.rowCount ?? 0,
      expiredPendingSignupsDeleted: pendingRes.rowCount ?? 0,
      expiredIdempotencyDeleted: idemRes.rowCount ?? 0,
      expiredRateWindowsDeleted: rateRes.rowCount ?? 0,
      expiredSessionsDeleted: sessionsRes.rowCount ?? 0,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:cleanup_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

/**
 * 构造真实 cleanup outbox 消费者：
 * - link.reported：通知在任管理员处理外链举报；
 * - domain.policy.changed：清理受阻断/过期临时外链引用并通知在任管理员；
 * - case.transferred / topic.request_submitted：通知对应版块在任版主与管理员；
 * - release.finished：通知管理员并触发一次临时键清理。
 */
export function createCleanupConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("cleanup");
  return {
    name: "cleanup",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();

      if (event.kind === "link.reported") {
        const admins = await findActiveAdminUserIds(deps.pool);
        const caseId =
          typeof event.payload.caseId === "string"
            ? event.payload.caseId
            : event.aggregateId;
        const reason =
          typeof event.payload.reason === "string" ? event.payload.reason : "外链风险举报";
        for (const adminId of admins) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: adminId,
            eventKey: `${event.eventKey}:${adminId}`,
            kind: "moderation",
            target: {
              title: "收到新的外链举报",
              excerpt: `举报原因：${reason}，请及时核查处置。`,
              link: "/admin/links",
              caseId,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "domain.policy.changed") {
        const hostAscii =
          typeof event.payload.hostAscii === "string"
            ? event.payload.hostAscii.toLowerCase()
            : null;
        const action =
          typeof event.payload.action === "string" ? event.payload.action : "";
        if (hostAscii && action === "block") {
          await deps.pool.query(
            `UPDATE "outbound_links"
             SET "state" = 'revoked', "updated_at" = $2
             WHERE "host_ascii" = $1
               AND "source_type" = 'legacy'
               AND "state" = 'active'`,
            [hostAscii, now],
          );
        }
        const admins = await findActiveAdminUserIds(deps.pool);
        for (const adminId of admins) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: adminId,
            eventKey: `${event.eventKey}:${adminId}`,
            kind: "platform",
            target: {
              title: "外链域名策略已更新",
              excerpt: hostAscii
                ? `域名 ${hostAscii} 策略已变更（${action || "updated"}）。`
                : "站外链接域名策略有新版本生效。",
              link: "/admin/links",
              hostAscii,
              action,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "case.transferred" || event.kind === "topic.request_submitted") {
        const categoryId =
          typeof event.payload.categoryId === "string" ? event.payload.categoryId : null;
        const excludeId =
          typeof event.payload.fromUserId === "string"
            ? event.payload.fromUserId
            : typeof event.payload.authorId === "string"
              ? event.payload.authorId
              : null;
        const reviewers = await findCategoryReviewerIds(deps.pool, categoryId, excludeId);
        for (const reviewerId of reviewers) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: reviewerId,
            eventKey: `${event.eventKey}:${reviewerId}`,
            kind: "moderation",
            target: {
              title:
                event.kind === "case.transferred"
                  ? "有审核案件转交待接手"
                  : "收到新的主题维护请求",
              excerpt:
                event.kind === "case.transferred"
                  ? "请前往案件队列核查回避状态并接手处理。"
                  : "主题作者提交了维护请求，请前往审阅。",
              link: "/admin/cases",
              aggregateId: event.aggregateId,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "release.finished") {
        await runCleanupSchedulerTick(deps.pool, { now, storage: deps.storage });
        const admins = await findActiveAdminUserIds(deps.pool);
        const version =
          typeof event.payload.version === "string" ? event.payload.version : "";
        for (const adminId of admins) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: adminId,
            eventKey: `${event.eventKey}:${adminId}`,
            kind: "platform",
            target: {
              title: "版本发布流程已完成",
              excerpt: version
                ? `版本 ${version} 已完成发布与健康校验。`
                : "版本发布流程已结束，请确认运行状态。",
              link: "/admin/updates",
              version,
            },
            now,
          });
        }
      }
    },
  };
}
