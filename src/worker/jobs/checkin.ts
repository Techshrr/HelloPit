import { getEventKindsForConsumer } from "./event-map";
import { insertNotificationIdempotent } from "./notifications";
import type { RegisteredConsumer, WorkerRuntimeDeps } from "./types";

const STREAK_MILESTONES = new Set([7, 14, 30, 60, 100, 365]);

/**
 * 构造真实 checkin outbox 消费者：
 * - 绝不重复加 XP（checkins/service.ts 已在同事务内写入 xp_entries）；
 * - 幂等核验并发送连续签到里程碑站内祝贺通知。
 */
export function createCheckinConsumer(deps: WorkerRuntimeDeps): RegisteredConsumer {
  const eventKinds = getEventKindsForConsumer("checkin");
  return {
    name: "checkin",
    eventKinds,
    handler: async ({ event }) => {
      const now = deps.now ? deps.now() : new Date();
      const userId =
        typeof event.payload.userId === "string"
          ? event.payload.userId
          : event.aggregateId;
      if (!/^[1-9][0-9]*$/.test(userId)) return;

      const day =
        typeof event.payload.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(event.payload.day)
          ? event.payload.day
          : null;
      const payloadStreak = Number(event.payload.streak ?? 0);

      let streak = Number.isFinite(payloadStreak) && payloadStreak > 0 ? Math.floor(payloadStreak) : 0;
      if (streak === 0 && day) {
        const res = await deps.pool.query<{ receipt: { streak?: number } | null }>(
          `SELECT "receipt" FROM "checkins" WHERE "user_id" = $1 AND "day" = $2::date LIMIT 1`,
          [userId, day],
        );
        const recStreak = Number(res.rows[0]?.receipt?.streak ?? 0);
        if (Number.isFinite(recStreak) && recStreak > 0) {
          streak = Math.floor(recStreak);
        }
      }

      if (STREAK_MILESTONES.has(streak)) {
        await insertNotificationIdempotent(deps.pool, {
          recipientId: userId,
          eventKey: `checkin.milestone:${userId}:${day ?? event.id}:${streak}`,
          kind: "growth",
          target: {
            title: `已连续签到 ${streak} 天`,
            excerpt: "感谢您的坚持与活跃，前往签到页查看本月记录与任务进度。",
            link: "/checkin",
            day,
            streak,
          },
          now,
        });
      }
    },
  };
}
