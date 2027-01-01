import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import {
  addCalendarDays,
  ensureGrowthAccount,
  formatDayInTimeZone,
  getDbClockAndDay,
  getGrowthRuntimeConfig,
  grantXpEntry,
  startOfDayInTimeZone,
} from "@/modules/growth";

type Queryable = Pool | PoolClient;

export type TaskPeriodType = "once" | "day" | "lifetime";
export type TaskInstanceState = "active" | "claimable" | "claimed" | "expired" | "reversed";
export type TaskEventKey =
  | "profile"
  | "first_topic"
  | "check_today"
  | "save_today"
  | "useful_answers"
  | "days_30";

const DEFAULT_TASK_ACTION_PATHS: Record<TaskEventKey, string> = {
  profile: "/settings/profile",
  first_topic: "/new",
  check_today: "/check-in",
  save_today: "/",
  useful_answers: "/c/qa",
  days_30: "/check-in",
};

const DISABLED_CLAIM_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export function periodKeyForTask(periodType: TaskPeriodType, todayDay: string): string {
  if (periodType === "once") return "once";
  if (periodType === "day") return todayDay;
  return "lifetime";
}

export function expiresAtForDailyTask(todayDay: string, timeZone: string): Date {
  const nextDay = addCalendarDays(todayDay, 1);
  return startOfDayInTimeZone(nextDay, timeZone);
}

/**
 * 动态查找当前启用的问答分区入口路径（useful_answers）。
 */
async function resolveQaActionPath(db: Queryable): Promise<string> {
  const res = await db.query<{ slug: string }>(
    `SELECT "slug"
     FROM "categories"
     WHERE "is_qa" = true AND "status" = 'active'
     ORDER BY "position" ASC, "id" ASC
     LIMIT 1`,
  );
  const slug = res.rows[0]?.slug;
  return slug ? `/c/${slug}` : "/";
}

/**
 * badge_sources 多来源授予：
 * - 插入 badge_sources(user_id, badge_id, source_key)（幂等）
 * - 确保 user_badges(user_id, badge_id) 处于有效显示状态 (revoked_at IS NULL)
 */
export async function grantBadgeSource(
  client: PoolClient,
  params: {
    userId: string;
    badgeId: string;
    sourceKey: string;
    reason: string;
    now?: Date;
  },
): Promise<{ granted: boolean }> {
  const now = params.now ?? new Date();
  const srcRes = await client.query(
    `INSERT INTO "badge_sources" ("user_id", "badge_id", "source_key", "revoked_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, NULL, $4, $4)
     ON CONFLICT ("user_id", "badge_id", "source_key") DO NOTHING
     RETURNING "id"`,
    [params.userId, params.badgeId, params.sourceKey, now],
  );

  // 确保公开展示行存在且未撤销
  await client.query(
    `INSERT INTO "user_badges" ("user_id", "badge_id", "reason", "granted_at", "revoked_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, NULL, $4, $4)
     ON CONFLICT ("user_id", "badge_id")
     DO UPDATE SET "revoked_at" = NULL, "updated_at" = $4`,
    [params.userId, params.badgeId, params.reason, now],
  );

  return { granted: (srcRes.rowCount ?? 0) > 0 };
}

/**
 * badge_sources 多来源撤回保护：
 * - 仅将当前 source_key 对应的来源行标记 revoked_at
 * - 只有当该用户该徽章再无任何有效来源时，才将 user_badges.revoked_at 置位
 */
export async function revokeBadgeSource(
  client: PoolClient,
  params: {
    userId: string;
    badgeId: string;
    sourceKey: string;
    now?: Date;
  },
): Promise<{ sourceRevoked: boolean; badgeRemoved: boolean; remainingSources: number }> {
  const now = params.now ?? new Date();
  const updRes = await client.query(
    `UPDATE "badge_sources"
     SET "revoked_at" = $4, "updated_at" = $4
     WHERE "user_id" = $1 AND "badge_id" = $2 AND "source_key" = $3 AND "revoked_at" IS NULL`,
    [params.userId, params.badgeId, params.sourceKey, now],
  );
  const sourceRevoked = (updRes.rowCount ?? 0) > 0;

  const remRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM "badge_sources"
     WHERE "user_id" = $1 AND "badge_id" = $2 AND "revoked_at" IS NULL`,
    [params.userId, params.badgeId],
  );
  const remainingSources = Number(remRes.rows[0]?.cnt ?? "0");

  let badgeRemoved = false;
  if (remainingSources === 0) {
    const rmRes = await client.query(
      `UPDATE "user_badges"
       SET "revoked_at" = $3, "updated_at" = $3
       WHERE "user_id" = $1 AND "badge_id" = $2 AND "revoked_at" IS NULL`,
      [params.userId, params.badgeId, now],
    );
    badgeRemoved = (rmRes.rowCount ?? 0) > 0;
  }

  return { sourceRevoked, badgeRemoved, remainingSources };
}

interface ActiveTaskDef {
  id: string;
  slug: string;
  revision: string;
  title: string;
  period_type: TaskPeriodType;
  event: TaskEventKey;
  target: number;
  xp: number;
  badge_id: string | null;
  badge_slug: string | null;
  starts_at: Date;
  ends_at: Date | null;
  state: string;
}

/**
 * 在事务内幂等确保用户当前周期的任务实例已创建，并将过期的每日未领任务置为 expired。
 */
export async function ensureTaskInstancesForUser(
  client: PoolClient,
  userId: string,
  todayDay: string,
  timeZone: string,
  now: Date,
): Promise<void> {
  // 1. 将已超过 expires_at 的未领任务标记为 expired（保护已领取/已撤销）
  await client.query(
    `UPDATE "task_instances"
     SET "state" = 'expired', "version" = "version" + 1, "updated_at" = $2
     WHERE "user_id" = $1
       AND "state" IN ('active', 'claimable')
       AND "expires_at" IS NOT NULL
       AND "expires_at" <= $2`,
    [userId, now],
  );

  // 2. 读取当前已发布且在时间窗内的任务定义
  const defsRes = await client.query<ActiveTaskDef>(
    `SELECT
       td."id"::text,
       td."slug",
       td."revision"::text,
       td."title",
       td."period_type",
       td."event",
       td."target",
       td."xp",
       td."badge_id"::text,
       b."slug" AS badge_slug,
       td."starts_at",
       td."ends_at",
       td."state"
     FROM "task_definitions" td
     LEFT JOIN "badges" b ON b."id" = td."badge_id"
     WHERE td."state" = 'published'
       AND td."starts_at" <= $1
       AND (td."ends_at" IS NULL OR td."ends_at" > $1)`,
    [now],
  );

  for (const def of defsRes.rows) {
    const period = periodKeyForTask(def.period_type, todayDay);
    const expiresAt =
      def.period_type === "day"
        ? expiresAtForDailyTask(todayDay, timeZone)
        : def.ends_at
          ? new Date(def.ends_at.getTime() + DISABLED_CLAIM_GRACE_MS)
          : null;
    const snapshot = {
      slug: def.slug,
      revision: def.revision,
      title: def.title,
      periodType: def.period_type,
      event: def.event,
      target: def.target,
      xp: def.xp,
      badgeId: def.badge_id,
      badgeSlug: def.badge_slug,
    };
    await client.query(
      `INSERT INTO "task_instances"
         ("user_id", "definition_id", "task_key", "period", "progress", "snapshot", "state", "expires_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, 0, $5::jsonb, 'active', $6, $7, $7)
       ON CONFLICT ("user_id", "task_key", "period") DO NOTHING`,
      [userId, def.id, def.slug, period, JSON.stringify(snapshot), expiresAt, now],
    );
  }
}

export interface RecordTaskEventParams {
  userId: string;
  event: TaskEventKey;
  eventKey: string;
  delta?: number;
  occurredDay?: string;
  timeZone?: string;
  now?: Date;
}

/**
 * 推进指定事件对应的任务实例进度（基于 progress_events(instance_id, event_key) 严格去重）。
 * - 每日任务按 occurredDay 定位周期，避免跨午夜串期
 * - 只更新 active 状态的实例，达标后转为 claimable
 */
export async function recordTaskEvent(
  client: PoolClient,
  params: RecordTaskEventParams,
): Promise<{ updatedInstances: number }> {
  const now = params.now ?? new Date();
  const timeZone = params.timeZone ?? "Asia/Shanghai";
  const todayDay = params.occurredDay ?? formatDayInTimeZone(now, timeZone);
  const delta = Math.max(1, Math.trunc(params.delta ?? 1));

  await ensureTaskInstancesForUser(client, params.userId, todayDay, timeZone, now);

  // 查找匹配 event 且仍处于 active 的实例
  const instRes = await client.query<{
    id: string;
    period: string;
    progress: number;
    snapshot: Record<string, unknown>;
    state: TaskInstanceState;
    expires_at: Date | null;
  }>(
    `SELECT "id"::text, "period", "progress", "snapshot", "state", "expires_at"
     FROM "task_instances"
     WHERE "user_id" = $1
       AND ("snapshot"->>'event') = $2
       AND "state" = 'active'
       AND (
         ("snapshot"->>'periodType') <> 'day'
         OR "period" = $3
       )
       AND ("expires_at" IS NULL OR "expires_at" > $4)
     FOR UPDATE`,
    [params.userId, params.event, todayDay, now],
  );

  let updatedInstances = 0;
  for (const inst of instRes.rows) {
    const evInsert = await client.query(
      `INSERT INTO "progress_events" ("instance_id", "event_key", "delta", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT ("instance_id", "event_key") DO NOTHING
       RETURNING "id"`,
      [inst.id, params.eventKey, delta, now],
    );
    if ((evInsert.rowCount ?? 0) === 0) continue;

    const target = Number(inst.snapshot.target ?? 1);
    const nextProgress = Math.min(target, inst.progress + delta);
    const nextState: TaskInstanceState = nextProgress >= target ? "claimable" : "active";

    await client.query(
      `UPDATE "task_instances"
       SET "progress" = $2,
           "state" = $3,
           "version" = "version" + 1,
           "updated_at" = $4
       WHERE "id" = $1`,
      [inst.id, nextProgress, nextState, now],
    );
    if (nextState === "claimable") {
      await enqueueDomainMailJob({
        client,
        userId: params.userId,
        template: "task_ready",
        eventKey: `mail:task_ready:${inst.id}`,
      });
    }
    updatedInstances += 1;
  }

  return { updatedInstances };
}

/**
 * 同步用户实时可判定任务状态（profile 已验证且有显示名与简介、days_30 与 actual_total、check_today）。
 */
async function syncDerivableTaskProgress(
  client: PoolClient,
  userId: string,
  todayDay: string,
  timeZone: string,
  now: Date,
): Promise<void> {
  const userRes = await client.query<{
    verified_at: Date | null;
    display_name: string;
    bio: string | null;
  }>(
    `SELECT "verified_at", "display_name", "bio" FROM "users" WHERE "id" = $1`,
    [userId],
  );
  const u = userRes.rows[0];
  if (u && u.verified_at && u.display_name.trim().length > 0 && (u.bio ?? "").trim().length > 0) {
    await recordTaskEvent(client, {
      userId,
      event: "profile",
      eventKey: `profile:complete:${userId}`,
      delta: 1,
      occurredDay: todayDay,
      timeZone,
      now,
    });
  }

  // 检查今日实签（仅 actual，补签不计任务）
  const ckRes = await client.query<{ id: string }>(
    `SELECT "id"::text FROM "checkins" WHERE "user_id" = $1 AND "day" = $2::date AND "kind" = 'actual'`,
    [userId, todayDay],
  );
  if (ckRes.rows[0]) {
    await recordTaskEvent(client, {
      userId,
      event: "check_today",
      eventKey: `checkin:actual:${todayDay}`,
      delta: 1,
      occurredDay: todayDay,
      timeZone,
      now,
    });
  }

  // 检查当日收藏他人公开主题（save_today）
  const saveRes = await client.query<{ resource_id: string }>(
    `SELECT b."resource_id"::text
     FROM "bookmarks" b
     INNER JOIN "topics" t ON t."id" = b."resource_id"
     WHERE b."user_id" = $1
       AND b."kind" = 'topic'
       AND t."author_id" <> $1
       AND t."status" = 'published'
       AND b."created_at" >= $2
       AND b."created_at" < $3
     ORDER BY b."created_at" ASC
     LIMIT 1`,
    [
      userId,
      startOfDayInTimeZone(todayDay, timeZone),
      startOfDayInTimeZone(addCalendarDays(todayDay, 1), timeZone),
    ],
  );
  if (saveRes.rows[0]) {
    await recordTaskEvent(client, {
      userId,
      event: "save_today",
      eventKey: `save_today:${todayDay}:${saveRes.rows[0].resource_id}`,
      delta: 1,
      occurredDay: todayDay,
      timeZone,
      now,
    });
  }
}

export interface TaskListItemDto {
  id: string;
  slug: string;
  title: string;
  periodType: TaskPeriodType;
  period: string;
  target: number;
  progress: number;
  rewardXp: number;
  badgeSlug: string | null;
  expiresAt: string | null;
  state: TaskInstanceState;
  action: string | null;
}

const STATE_SORT_ORDER: Record<TaskInstanceState, number> = {
  claimable: 0,
  active: 1,
  claimed: 2,
  expired: 3,
  reversed: 4,
};

export async function listUserTasks(
  userId: string,
  params: { type?: "once" | "day" | "lifetime" | "claimed"; page?: number; pageSize?: number } = {},
): Promise<{ items: TaskListItemDto[]; page: number; pageSize: number; hasMore: boolean; total: number }> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.tasks) {
    throw new AppError("NOT_FOUND", { message: "任务中心暂未启用" });
  }

  const { now, day: todayDay } = await getDbClockAndDay(pool, cfg.timezone);
  const qaPath = await resolveQaActionPath(pool);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await ensureTaskInstancesForUser(client, userId, todayDay, cfg.timezone, now);
    await syncDerivableTaskProgress(client, userId, todayDay, cfg.timezone, now);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const rowsRes = await pool.query<{
    id: string;
    task_key: string;
    period: string;
    progress: number;
    snapshot: Record<string, unknown>;
    state: TaskInstanceState;
    expires_at: Date | null;
  }>(
    `SELECT
       "id"::text,
       "task_key",
       "period",
       "progress",
       "snapshot",
       "state",
       "expires_at"
     FROM "task_instances"
     WHERE "user_id" = $1`,
    [userId],
  );

  const allMapped: TaskListItemDto[] = rowsRes.rows
    .map((r) => {
      const snap = r.snapshot ?? {};
      const periodType = (snap.periodType as TaskPeriodType | undefined) ?? "once";
      const event = (snap.event as TaskEventKey | undefined) ?? "profile";
      const action =
        event === "useful_answers"
          ? qaPath
          : (DEFAULT_TASK_ACTION_PATHS[event] ?? "/");
      return {
        id: r.id,
        slug: r.task_key,
        title: String(snap.title ?? r.task_key),
        periodType,
        period: r.period,
        target: Number(snap.target ?? 1),
        progress: r.progress,
        rewardXp: Number(snap.xp ?? 0),
        badgeSlug: typeof snap.badgeSlug === "string" ? snap.badgeSlug : null,
        expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
        state: r.state,
        action,
      };
    })
    .filter((item) => {
      // 每日任务只展示当日周期（已完成页签可看历史已领）
      if (params.type === "claimed") return item.state === "claimed";
      if (item.periodType === "day" && item.period !== todayDay && item.state !== "claimed") {
        return false;
      }
      if (params.type === "once") return item.periodType === "once" && item.state !== "claimed";
      if (params.type === "day") return item.periodType === "day" && item.period === todayDay;
      if (params.type === "lifetime") return item.periodType === "lifetime" && item.state !== "claimed";
      return true;
    });

  allMapped.sort((a, b) => {
    const sDiff = STATE_SORT_ORDER[a.state] - STATE_SORT_ORDER[b.state];
    if (sDiff !== 0) return sDiff;
    if (a.period > b.period) return -1;
    if (a.period < b.period) return 1;
    return a.slug.localeCompare(b.slug);
  });

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;
  const sliced = allMapped.slice(offset, offset + pageSize);

  return {
    items: sliced,
    page,
    pageSize,
    hasMore: offset + pageSize < allMapped.length,
    total: allMapped.length,
  };
}

/**
 * 任务中心暂停期间的只读历史查询：仅返回本人已完成（claimed）记录，不派发新实例、不修改状态。
 */
export async function listUserTaskHistoryReadOnly(
  userId: string,
  params: { page?: number; pageSize?: number } = {},
): Promise<{ items: TaskListItemDto[]; page: number; pageSize: number; hasMore: boolean; total: number }> {
  const pool = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "task_instances"
       WHERE "user_id" = $1 AND "state" = 'claimed'`,
      [userId],
    ),
    pool.query<{
      id: string;
      task_key: string;
      period: string;
      progress: number;
      snapshot: Record<string, unknown>;
      state: TaskInstanceState;
      expires_at: Date | null;
    }>(
      `SELECT
         "id"::text,
         "task_key",
         "period",
         "progress",
         "snapshot",
         "state",
         "expires_at"
       FROM "task_instances"
       WHERE "user_id" = $1 AND "state" = 'claimed'
       ORDER BY "claimed_at" DESC NULLS LAST, "id" DESC
       LIMIT $2 OFFSET $3`,
      [userId, pageSize, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.count ?? "0");
  const items: TaskListItemDto[] = rowsRes.rows.map((r) => {
    const snap = r.snapshot ?? {};
    const periodType = (snap.periodType as TaskPeriodType | undefined) ?? "once";
    return {
      id: r.id,
      slug: r.task_key,
      title: String(snap.title ?? r.task_key),
      periodType,
      period: r.period,
      target: Number(snap.target ?? 1),
      progress: r.progress,
      rewardXp: Number(snap.xp ?? 0),
      badgeSlug: typeof snap.badgeSlug === "string" ? snap.badgeSlug : null,
      expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
      state: r.state,
      action: null,
    };
  });

  return {
    items,
    page,
    pageSize,
    hasMore: offset + items.length < total,
    total,
  };
}

export interface ClaimTaskResultDto {
  id: string;
  state: "claimed" | "already_claimed";
  xp: number;
  badgeSlug: string | null;
}

/**
 * 主动领取任务奖励：
 * - 锁顺序：growth_accounts → task_instances FOR UPDATE
 * - 已领取：幂等返回 already_claimed（不重复发 XP/徽章）
 * - 每日任务跨日过期 / 下架超 7 天领取期：409 TASK_NOT_READY
 * - 领奖前复核实时资格（例如 save_today 收藏主题在领取时仍公开有效）
 * - 同一事务写 xp_entries(kind='task', 不占 40 上限)、badge_sources + user_badges、outbox(task.completed)
 */
export async function claimTask(
  userId: string,
  instanceId: string,
): Promise<ClaimTaskResultDto> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.tasks) {
    throw new AppError("NOT_FOUND", { message: "任务中心暂未启用" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { now, day: todayDay } = await getDbClockAndDay(client, cfg.timezone);

    // 1. 锁用户并核对账号有效状态（封禁/注销/未验证不得领取）
    const userRes = await client.query<{ status: string; verified_at: Date | null }>(
      `SELECT "status", "verified_at" FROM "users" WHERE "id" = $1 FOR UPDATE`,
      [userId],
    );
    const userRow = userRes.rows[0];
    if (!userRow) {
      throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
    }
    if (!userRow.verified_at || userRow.status !== "active") {
      throw new AppError("ACCOUNT_RESTRICTED", {
        message: "当前账号未验证或处于受限状态，暂不可领取任务奖励",
      });
    }

    // 2. 锁成长账户
    await ensureGrowthAccount(client, userId, { lock: true });

    // 3. 锁任务实例
    const instRes = await client.query<{
      id: string;
      user_id: string;
      definition_id: string;
      task_key: string;
      period: string;
      progress: number;
      snapshot: Record<string, unknown>;
      state: TaskInstanceState;
      expires_at: Date | null;
    }>(
      `SELECT
         "id"::text,
         "user_id"::text,
         "definition_id"::text,
         "task_key",
         "period",
         "progress",
         "snapshot",
         "state",
         "expires_at"
       FROM "task_instances"
       WHERE "id" = $1 AND "user_id" = $2
       FOR UPDATE`,
      [instanceId, userId],
    );
    const inst = instRes.rows[0];
    if (!inst) {
      throw new AppError("NOT_FOUND", { message: "任务实例不存在" });
    }

    const snap = inst.snapshot ?? {};
    const xpReward = Number(snap.xp ?? 0);
    const badgeId = typeof snap.badgeId === "string" ? snap.badgeId : null;
    const badgeSlug = typeof snap.badgeSlug === "string" ? snap.badgeSlug : null;
    const periodType = (snap.periodType as TaskPeriodType | undefined) ?? "once";
    const event = (snap.event as TaskEventKey | undefined) ?? "profile";

    // 并发双击或重复领取：返回原结果，不重复写账/授徽章
    if (inst.state === "claimed") {
      await client.query("COMMIT");
      return {
        id: inst.id,
        state: "already_claimed",
        xp: xpReward,
        badgeSlug,
      };
    }

    if (inst.state === "reversed" || inst.state === "expired") {
      throw new AppError("TASK_NOT_READY", {
        message: inst.state === "expired" ? "任务已过领取期限" : "该任务奖励已撤销",
      });
    }

    // 每日零点截止检查
    if (periodType === "day" && inst.period !== todayDay) {
      await client.query(
        `UPDATE "task_instances" SET "state" = 'expired', "updated_at" = $2 WHERE "id" = $1`,
        [inst.id, now],
      );
      await client.query("COMMIT");
      throw new AppError("TASK_NOT_READY", { message: "每日任务已跨日过期，不可领取" });
    }

    if (inst.expires_at && inst.expires_at.getTime() <= now.getTime()) {
      await client.query(
        `UPDATE "task_instances" SET "state" = 'expired', "updated_at" = $2 WHERE "id" = $1`,
        [inst.id, now],
      );
      await client.query("COMMIT");
      throw new AppError("TASK_NOT_READY", { message: "任务领取窗口已过期" });
    }

    // 下架任务保留 7 天领取期
    const defRes = await client.query<{ state: string; ends_at: Date | null; updated_at: Date }>(
      `SELECT "state", "ends_at", "updated_at" FROM "task_definitions" WHERE "id" = $1`,
      [inst.definition_id],
    );
    const def = defRes.rows[0];
    if (def && def.state !== "published") {
      const graceBase = def.ends_at ?? def.updated_at;
      const graceEnd = graceBase.getTime() + DISABLED_CLAIM_GRACE_MS;
      if (now.getTime() > graceEnd) {
        await client.query(
          `UPDATE "task_instances" SET "state" = 'expired', "updated_at" = $2 WHERE "id" = $1`,
          [inst.id, now],
        );
        await client.query("COMMIT");
        throw new AppError("TASK_NOT_READY", { message: "下架任务已超过 7 天领奖期限" });
      }
    }

    if (inst.state !== "claimable") {
      throw new AppError("TASK_NOT_READY", { message: "任务尚未达标，暂不可领取" });
    }

    // 领取前复核资格：save_today 需确认当日收藏的他人公开主题领取时仍公开有效
    if (event === "save_today") {
      const dayStart = startOfDayInTimeZone(todayDay, cfg.timezone);
      const dayEnd = startOfDayInTimeZone(addCalendarDays(todayDay, 1), cfg.timezone);
      const checkSave = await client.query<{ id: string }>(
        `SELECT b."id"::text
         FROM "bookmarks" b
         INNER JOIN "topics" t ON t."id" = b."resource_id"
         WHERE b."user_id" = $1
           AND b."kind" = 'topic'
           AND t."author_id" <> $1
           AND t."status" = 'published'
           AND b."created_at" >= $2
           AND b."created_at" < $3
         LIMIT 1`,
        [userId, dayStart, dayEnd],
      );
      if (!checkSave.rows[0]) {
        throw new AppError("TASK_NOT_READY", {
          message: "当日未持有有效的他人公开主题收藏，暂不满足领取条件",
        });
      }
    }

    await client.query(
      `UPDATE "task_instances"
       SET "state" = 'claimed',
           "claimed_at" = $2,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1`,
      [inst.id, now],
    );

    // 发放 XP（不占 40 XP 贡献日上限）
    if (xpReward > 0) {
      await grantXpEntry(client, {
        userId,
        sourceKey: `task:${inst.task_key}:${inst.period}:claim`,
        kind: "task",
        rawXp: xpReward,
        day: todayDay,
        reason: `完成任务：${String(snap.title ?? inst.task_key)}`,
        now,
      });
    }

    // 多来源徽章授予
    if (badgeId) {
      await grantBadgeSource(client, {
        userId,
        badgeId,
        sourceKey: `task:${inst.task_key}:${inst.period}`,
        reason: `完成任务「${String(snap.title ?? inst.task_key)}」获得`,
        now,
      });
    }

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at", "created_at", "updated_at")
       VALUES ($1, 'task.completed', $2, 1, $3::jsonb, 'pending', $4, $4, $4)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `task.completed:${userId}:${inst.task_key}:${inst.period}`,
        inst.id,
        JSON.stringify({
          userId,
          instanceId: inst.id,
          taskKey: inst.task_key,
          period: inst.period,
          xp: xpReward,
          badgeSlug,
        }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: inst.id,
      state: "claimed",
      xp: xpReward,
      badgeSlug,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
