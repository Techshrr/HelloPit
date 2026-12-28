import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import {
  reconcileGiveawayInventory,
  runGiveawayOpsTick,
  sendClaimReminders,
} from "../../modules/giveaway-ops/worker-jobs";
import { purgeExpiredFulfilmentContacts } from "../../modules/giveaway-ops/fulfilment";
import { getSiteContextFallback } from "../../modules/identity/http-helpers";
import { enqueueMailJob } from "../../modules/mail/queue";
import { isTemplateAllowedByPrefs } from "../../modules/mail/unsubscribe";
import { getEventKindsForConsumer } from "./event-map";
import { findActiveAdminUserIds, insertNotificationIdempotent } from "./notifications";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

async function isGiveawaysFeatureEnabled(pool: Pool): Promise<boolean> {
  const res = await pool.query<{ value: { giveaways?: boolean } | null }>(
    `SELECT "value"
     FROM "settings"
     WHERE "config_key" = 'features'
       AND "state" = 'published'
     ORDER BY "revision" DESC
     LIMIT 1`,
  );
  const val = res.rows[0]?.value;
  if (val && typeof val.giveaways === "boolean") {
    return val.giveaways;
  }
  return true;
}

/**
 * 定时抽奖调度器（并发安全，受 features.giveaways 与库存对账冻结保护）：
 * 1. PostgreSQL 咨询锁防止多 Worker 实例并发重复开奖；
 * 2. 若 features.giveaways=false，跳过新活动开启/快照/开奖，但保留催领提醒与 30 日实物地址清理；
 * 3. 先执行库存对账（不一致自动暂停活动并写审计），再执行 runGiveawayOpsTick。
 */
export async function runGiveawaySchedulerTick(
  pool: Pool,
  options: { now?: Date } = {},
): Promise<Record<string, unknown>> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:giveaway_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return { skippedLocked: true };
    }

    const now = options.now ?? new Date();
    const enabled = await isGiveawaysFeatureEnabled(pool);
    if (!enabled) {
      const reminders = await sendClaimReminders({ now });
      const purged = await purgeExpiredFulfilmentContacts({ now });
      logger.info("giveaway.scheduler_feature_disabled", {
        remindersSent: reminders.sentInApp,
        purgedCount: purged.purgedCount,
      });
      return {
        featureEnabled: false,
        reminders,
        purgedCount: purged.purgedCount,
      };
    }

    const reconciled = await reconcileGiveawayInventory({ pauseOnMismatch: true, now });
    const mismatches = reconciled.filter((item) => !item.ok);
    if (mismatches.length > 0) {
      logger.error("giveaway.inventory_mismatch_detected", {
        count: mismatches.length,
        giveawayIds: mismatches.map((m) => m.giveawayId),
      });
    }

    const tick = await runGiveawayOpsTick({ now });
    return {
      featureEnabled: true,
      reconciledCount: reconciled.length,
      mismatchCount: mismatches.length,
      ...tick,
    };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:giveaway_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

async function notifyAwardsOffered(
  pool: Pool,
  params: { giveawayId?: string; awardId?: string; now: Date },
): Promise<number> {
  const whereSql = params.awardId
    ? `a."id" = $1`
    : `a."giveaway_id" = $1 AND a."status" = 'offered'`;
  const targetId = params.awardId ?? params.giveawayId;
  if (!targetId || !/^[1-9][0-9]*$/.test(targetId)) return 0;

  const res = await pool.query<{
    award_id: string;
    giveaway_id: string;
    giveaway_title: string;
    unit_label: string;
    user_id: string;
    email: string;
    mail_prefs: Record<string, unknown> | null;
    expires_at: Date;
  }>(
    `SELECT
       a."id"::text AS award_id,
       a."giveaway_id"::text,
       g."title" AS giveaway_title,
       pu."label" AS unit_label,
       ge."user_id"::text,
       u."email",
       u."mail_prefs",
       a."expires_at"
     FROM "awards" a
     INNER JOIN "giveaways" g ON g."id" = a."giveaway_id"
     INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
     INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
     INNER JOIN "users" u ON u."id" = ge."user_id"
     WHERE ${whereSql}
       AND u."status" = 'active'`,
    [targetId],
  );

  const siteCtx = getSiteContextFallback();
  let notified = 0;

  for (const row of res.rows) {
    const eventKey = `award.offered:${row.award_id}`;
    const inserted = await insertNotificationIdempotent(pool, {
      recipientId: row.user_id,
      eventKey,
      kind: "giveaway",
      target: {
        title: "恭喜中奖，请及时领取",
        excerpt: `您在「${row.giveaway_title}」获得「${row.unit_label}」，请在截止时间前完成领取。`,
        link: `/me/giveaways/${row.giveaway_id}/claim`,
        giveawayId: row.giveaway_id,
        awardId: row.award_id,
        expiresAt: row.expires_at.toISOString(),
      },
      now: params.now,
    });
    if (inserted) notified += 1;

    if (isTemplateAllowedByPrefs("award_offer", row.mail_prefs)) {
      await enqueueMailJob(pool, {
        eventKey: `mail:${eventKey}`,
        template: "award_offer",
        expiresAt: row.expires_at,
        nextAt: params.now,
        payload: {
          userId: row.user_id,
          to: row.email,
          template: "award_offer",
          variables: {
            id: row.giveaway_id,
            title: row.giveaway_title,
            expiresAt: row.expires_at.toISOString(),
          },
          siteName: siteCtx.siteName,
          contactEmail: siteCtx.contactEmail,
          appUrl: siteCtx.appUrl,
          timezone: siteCtx.timezone,
        },
      });
    }
  }

  return notified;
}

/**
 * 构造真实 giveaway outbox 消费者（全部操作幂等，绝不重复发奖或发票号）。
 */
export function createGiveawayConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("giveaway");
  return {
    name: "giveaway",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();
      const giveawayId =
        typeof event.payload.giveawayId === "string"
          ? event.payload.giveawayId
          : event.kind.startsWith("giveaway.")
            ? event.aggregateId
            : "";

      if (event.kind === "giveaway.drawn") {
        const count = await notifyAwardsOffered(deps.pool, { giveawayId, now });
        if (count === 0 && giveawayId && /^[1-9][0-9]*$/.test(giveawayId)) {
          const gaRes = await deps.pool.query<{ owner_id: string; title: string }>(
            `SELECT "owner_id"::text, "title" FROM "giveaways" WHERE "id" = $1 LIMIT 1`,
            [giveawayId],
          );
          const ga = gaRes.rows[0];
          if (ga) {
            await insertNotificationIdempotent(deps.pool, {
              recipientId: ga.owner_id,
              eventKey: `${event.eventKey}:owner_summary`,
              kind: "giveaway",
              target: {
                title: "抽奖活动已开奖完成",
                excerpt: `活动「${ga.title}」已完成开奖流程。`,
                link: `/giveaways/${giveawayId}`,
                giveawayId,
              },
              now,
            });
          }
        }
        return;
      }

      if (event.kind === "award.offered") {
        const awardId =
          typeof event.payload.awardId === "string"
            ? event.payload.awardId
            : event.aggregateId;
        await notifyAwardsOffered(deps.pool, { awardId, now });
        return;
      }

      if (event.kind === "award.expiring") {
        await sendClaimReminders({ now });
        return;
      }

      if (event.kind === "award.claimed") {
        const awardId =
          typeof event.payload.awardId === "string"
            ? event.payload.awardId
            : event.aggregateId;
        const kind = typeof event.payload.kind === "string" ? event.payload.kind : "";
        if (giveawayId && /^[1-9][0-9]*$/.test(giveawayId)) {
          const gaRes = await deps.pool.query<{ owner_id: string; title: string }>(
            `SELECT "owner_id"::text, "title" FROM "giveaways" WHERE "id" = $1 LIMIT 1`,
            [giveawayId],
          );
          const ga = gaRes.rows[0];
          if (ga && kind === "physical") {
            await insertNotificationIdempotent(deps.pool, {
              recipientId: ga.owner_id,
              eventKey: event.eventKey,
              kind: "giveaway",
              target: {
                title: "有实物奖品待发货履约",
                excerpt: `活动「${ga.title}」有中奖者已提交收货信息，请尽快发货。`,
                link: `/admin/giveaways`,
                giveawayId,
                awardId,
              },
              now,
            });
          }
        }
        return;
      }

      if (event.kind === "award.delivered") {
        const awardId =
          typeof event.payload.awardId === "string"
            ? event.payload.awardId
            : event.aggregateId;
        if (/^[1-9][0-9]*$/.test(awardId)) {
          const res = await deps.pool.query<{
            user_id: string;
            giveaway_id: string;
            title: string;
          }>(
            `SELECT ge."user_id"::text, a."giveaway_id"::text, g."title"
             FROM "awards" a
             INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
             INNER JOIN "giveaways" g ON g."id" = a."giveaway_id"
             WHERE a."id" = $1 LIMIT 1`,
            [awardId],
          );
          const row = res.rows[0];
          if (row) {
            await insertNotificationIdempotent(deps.pool, {
              recipientId: row.user_id,
              eventKey: event.eventKey,
              kind: "giveaway",
              target: {
                title: "您的奖品已交付",
                excerpt: `活动「${row.title}」的奖品已标记为已交付，请查收。`,
                link: `/me/giveaways/${row.giveaway_id}/claim`,
                giveawayId: row.giveaway_id,
                awardId,
              },
              now,
            });
          }
        }
        return;
      }

      if (event.kind === "giveaway.entered") {
        const userId =
          typeof event.payload.userId === "string" ? event.payload.userId : "";
        if (userId && giveawayId) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: userId,
            eventKey: event.eventKey,
            kind: "giveaway",
            target: {
              title: "抽奖报名成功",
              excerpt: "您的参与资格已登记，开奖结果将在活动页公布。",
              link: `/giveaways/${giveawayId}`,
              giveawayId,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "giveaway.topic_permission_requested") {
        const authorId =
          typeof event.payload.authorId === "string" ? event.payload.authorId : "";
        const topicId =
          typeof event.payload.topicId === "string" ? event.payload.topicId : "";
        if (authorId) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: authorId,
            eventKey: event.eventKey,
            kind: "giveaway",
            target: {
              title: "有人申请在您的主题下挂载抽奖",
              excerpt: "请前往活动权限页同意或拒绝该挂载申请。",
              link: topicId ? `/t/${topicId}` : "/me/giveaways",
              giveawayId,
              topicId,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "giveaway.submitted") {
        const admins = await findActiveAdminUserIds(deps.pool);
        for (const adminId of admins) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: adminId,
            eventKey: `${event.eventKey}:${adminId}`,
            kind: "giveaway",
            target: {
              title: "有新的抽奖活动待审核",
              excerpt: "主办人已提交新活动，请前往后台完成审核。",
              link: "/admin/giveaways",
              giveawayId,
            },
            now,
          });
        }
        return;
      }

      // 其余生命周期状态变更：通知主办人
      if (giveawayId && /^[1-9][0-9]*$/.test(giveawayId)) {
        const gaRes = await deps.pool.query<{ owner_id: string; title: string }>(
          `SELECT "owner_id"::text, "title" FROM "giveaways" WHERE "id" = $1 LIMIT 1`,
          [giveawayId],
        );
        const ga = gaRes.rows[0];
        if (!ga) return;

        const labelMap: Record<string, string> = {
          "giveaway.approve": "抽奖活动已通过审核",
          "giveaway.approved": "抽奖活动已通过审核",
          "giveaway.return": "抽奖活动已退回修改",
          "giveaway.pause": "抽奖活动已暂停",
          "giveaway.resume": "抽奖活动已恢复",
          "giveaway.cancel": "抽奖活动已取消",
          "giveaway.frozen": "抽奖活动已截止并冻结快照",
          "giveaway.topic_permission_responded": "楼主已回复挂载权限申请",
        };
        await insertNotificationIdempotent(deps.pool, {
          recipientId: ga.owner_id,
          eventKey: event.eventKey,
          kind: "giveaway",
          target: {
            title: labelMap[event.kind] ?? "抽奖活动状态已更新",
            excerpt: `活动「${ga.title}」状态已更新。`,
            link: `/giveaways/${giveawayId}`,
            giveawayId,
            eventKind: event.kind,
          },
          now,
        });
      }
    },
  };
}
