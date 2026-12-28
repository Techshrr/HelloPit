import type { Pool } from "pg";
import { logger } from "../../lib/logger";
import { formatDayInTimeZone } from "../../modules/growth/rules";
import { getGrowthRuntimeConfig, grantXpEntry } from "../../modules/growth/service";
import { getSiteContextFallback } from "../../modules/identity/http-helpers";
import { enqueueMailJob } from "../../modules/mail/queue";
import { isTemplateAllowedByPrefs } from "../../modules/mail/unsubscribe";
import { rebuildRankingSnapshot } from "../../modules/rankings/service";
import { getEventKindsForConsumer } from "./event-map";
import { insertNotificationIdempotent } from "./notifications";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

const MATURED_XP_DEFAULT: Record<string, { kind: "topic" | "like" | "accepted"; rawXp: number; reason: string }> = {
  "content.matured": { kind: "topic", rawXp: 5, reason: "主题内容满期结算" },
  "vote.matured": { kind: "like", rawXp: 2, reason: "获赞满期结算" },
  "answer.matured": { kind: "accepted", rawXp: 10, reason: "回答采纳满期结算" },
};

/**
 * 定时刷新全部榜单快照（使用 PostgreSQL 咨询锁防止多实例并发重建）。
 */
export async function refreshRankingsTick(
  pool: Pool,
  options: { now?: Date } = {},
): Promise<{ skippedLocked: boolean; rebuilt: number; failed: number }> {
  const lockClient = await pool.connect();
  let acquired = false;
  try {
    const lockRes = await lockClient.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('openforum:rankings_scheduler')) AS locked`,
    );
    acquired = Boolean(lockRes.rows[0]?.locked);
    if (!acquired) {
      return { skippedLocked: true, rebuilt: 0, failed: 0 };
    }

    const targets: Array<{ board: "level" | "checkin" | "contribution" | "activity"; period: "all" | "week" | "month" }> = [
      { board: "level", period: "all" },
      { board: "checkin", period: "week" },
      { board: "checkin", period: "month" },
      { board: "checkin", period: "all" },
      { board: "contribution", period: "week" },
      { board: "contribution", period: "month" },
      { board: "contribution", period: "all" },
      { board: "activity", period: "week" },
      { board: "activity", period: "month" },
      { board: "activity", period: "all" },
    ];

    let rebuilt = 0;
    let failed = 0;
    for (const target of targets) {
      try {
        await rebuildRankingSnapshot(target.board, target.period, {
          overrideNow: options.now,
        });
        rebuilt += 1;
      } catch (err) {
        failed += 1;
        logger.warn("rankings.rebuild_failed", {
          board: target.board,
          period: target.period,
          error: err,
        });
      }
    }
    return { skippedLocked: false, rebuilt, failed };
  } finally {
    if (acquired) {
      await lockClient
        .query(`SELECT pg_advisory_unlock(hashtext('openforum:rankings_scheduler'))`)
        .catch(() => {});
    }
    lockClient.release();
  }
}

/**
 * 构造真实 growth outbox 消费者：
 * - level.changed / reward.reversed / task.completed 已在生产者事务内写入 xp_entries，绝不重复加/扣分；
 * - 负责幂等写入站内通知、可选 level_up 邮件入队与排行榜快照更新；
 * - content.matured / vote.matured / answer.matured 通过 sourceKey 唯一约束幂等结算待结算 XP。
 */
export function createGrowthConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("growth");
  return {
    name: "growth",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();

      if (event.kind === "growth.rules.published") {
        await rebuildRankingSnapshot("level", "all", { overrideNow: now });
        logger.info("growth.level_ranking_rebuilt", {
          eventId: event.id,
          revision: event.revision,
        });
        return;
      }

      if (event.kind === "award.tipped") {
        const toUserId =
          typeof event.payload.toUserId === "string" ? event.payload.toUserId : "";
        const amount =
          typeof event.payload.amount === "number" ? event.payload.amount : 1;
        const targetType =
          typeof event.payload.targetType === "string" ? event.payload.targetType : "topic";
        const targetId =
          typeof event.payload.targetId === "string" ? event.payload.targetId : "";
        if (toUserId) {
          await insertNotificationIdempotent(deps.pool, {
            recipientId: toUserId,
            eventKey: event.eventKey,
            kind: "wallet",
            target: {
              title: "收到一条赞赏",
              excerpt: `您的${targetType === "comment" ? "回复" : "主题"}收到了 ${amount} 积分赞赏。`,
              link: targetType === "topic" && targetId ? `/t/${targetId}` : "/me/wallet",
              targetType,
              targetId,
              amount,
            },
            now,
          });
        }
        return;
      }

      if (event.kind === "level.changed") {
        const userId =
          typeof event.payload.userId === "string"
            ? event.payload.userId
            : event.aggregateId;
        const previousLevel = Number(event.payload.previousLevel ?? 0);
        const newLevel = Number(event.payload.newLevel ?? previousLevel);
        const leveledUp = newLevel > previousLevel;

        await insertNotificationIdempotent(deps.pool, {
          recipientId: userId,
          eventKey: event.eventKey,
          kind: "growth",
          target: {
            title: leveledUp ? `恭喜升级至 Lv.${newLevel}` : `等级已调整为 Lv.${newLevel}`,
            excerpt: `您的等级由 Lv.${previousLevel} 变更为 Lv.${newLevel}。`,
            link: "/growth",
            previousLevel,
            newLevel,
          },
          now,
        });

        // 升级时按用户可选邮件偏好幂等入队 level_up 邮件
        if (leveledUp && /^[1-9][0-9]*$/.test(userId)) {
          const userRes = await deps.pool.query<{
            email: string;
            status: string;
            mail_prefs: Record<string, unknown> | null;
          }>(
            `SELECT "email", "status", "mail_prefs" FROM "users" WHERE "id" = $1 LIMIT 1`,
            [userId],
          );
          const user = userRes.rows[0];
          if (
            user &&
            user.status === "active" &&
            isTemplateAllowedByPrefs("level_up", user.mail_prefs)
          ) {
            const siteCtx = getSiteContextFallback();
            await enqueueMailJob(deps.pool, {
              eventKey: `mail:${event.eventKey}`,
              template: "level_up",
              expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
              nextAt: now,
              payload: {
                userId,
                to: user.email,
                template: "level_up",
                variables: { level: String(newLevel) },
                siteName: siteCtx.siteName,
                contactEmail: siteCtx.contactEmail,
                appUrl: siteCtx.appUrl,
                timezone: siteCtx.timezone,
              },
            });
          }
        }
        return;
      }

      if (event.kind === "reward.reversed") {
        const userId =
          typeof event.payload.userId === "string"
            ? event.payload.userId
            : event.aggregateId;
        const delta = Number(event.payload.delta ?? 0);
        await insertNotificationIdempotent(deps.pool, {
          recipientId: userId,
          eventKey: event.eventKey,
          kind: "growth",
          target: {
            title: "成长记录已冲正",
            excerpt: `一笔历史经验记录已按规则冲正（变动 ${delta} XP）。`,
            link: "/growth",
            delta,
          },
          now,
        });
        return;
      }

      if (event.kind === "task.completed") {
        const userId =
          typeof event.payload.userId === "string"
            ? event.payload.userId
            : event.aggregateId;
        const xp = Number(event.payload.xp ?? 0);
        const taskKey =
          typeof event.payload.taskKey === "string" ? event.payload.taskKey : "";
        await insertNotificationIdempotent(deps.pool, {
          recipientId: userId,
          eventKey: event.eventKey,
          kind: "growth",
          target: {
            title: "任务奖励已发放",
            excerpt:
              xp > 0
                ? `您已完成任务（${taskKey || "每日/阶段任务"}），获得 ${xp} XP。`
                : `您已完成任务（${taskKey || "每日/阶段任务"}）。`,
            link: "/tasks",
            taskKey,
            xp,
          },
          now,
        });
        return;
      }

      // content.matured / vote.matured / answer.matured
      const spec = MATURED_XP_DEFAULT[event.kind];
      if (spec) {
        const userId =
          typeof event.payload.userId === "string"
            ? event.payload.userId
            : event.aggregateId;
        if (!/^[1-9][0-9]*$/.test(userId)) {
          logger.warn("growth.matured_invalid_user", { eventId: event.id, kind: event.kind });
          return;
        }
        const sourceKey =
          typeof event.payload.sourceKey === "string" && event.payload.sourceKey.trim()
            ? event.payload.sourceKey.trim()
            : `outbox:${event.eventKey}`;

        const rawXp =
          typeof event.payload.rawXp === "number" && event.payload.rawXp > 0
            ? event.payload.rawXp
            : spec.rawXp;
        const reason =
          typeof event.payload.reason === "string" && event.payload.reason.trim()
            ? event.payload.reason.trim()
            : spec.reason;

        const cfg = await getGrowthRuntimeConfig();
        const day =
          typeof event.payload.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(event.payload.day)
            ? event.payload.day
            : formatDayInTimeZone(now, cfg.timezone);

        const client = await deps.pool.connect();
        try {
          await client.query("BEGIN");
          const existing = await client.query(
            `SELECT 1 FROM "xp_entries" WHERE "user_id" = $1 AND "source_key" = $2 LIMIT 1`,
            [userId, sourceKey],
          );
          if (existing.rowCount && existing.rowCount > 0) {
            await client.query("COMMIT");
            return;
          }
          await grantXpEntry(client, {
            userId,
            sourceKey,
            kind: spec.kind,
            rawXp,
            day,
            reason,
            now,
          });
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }
    },
  };
}
