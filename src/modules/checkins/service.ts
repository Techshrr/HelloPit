import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import {
  addCalendarDays,
  computeLevelProgress,
  computeStreaks,
  diffCalendarDays,
  ensureGrowthAccount,
  formatDayInTimeZone,
  getDbClockAndDay,
  getGrowthRuntimeConfig,
  getPublishedLevelRules,
  grantXpEntry,
  isValidDateKey,
  isValidMonthKey,
  listDaysInMonth,
  monthKeyOfDay,
  startOfDayInTimeZone,
} from "@/modules/growth";
import { recordTaskEvent } from "@/modules/tasks";

export interface CheckInReceiptDto {
  day: string;
  already: boolean;
  kind: "actual" | "repair";
  xp: number;
  streak: number;
  actualStreak: number;
  totalActual: number;
  level: number;
  leveledUp?: boolean;
  milestoneBonus?: number;
}

export interface CalendarDayDto {
  day: string;
  kind: "actual" | "repair" | "missed" | "today" | "future" | "locked";
  canRepair: boolean;
  reason?: string;
}

export interface CheckInCalendarDto {
  month: string;
  todayDay: string;
  timezone: string;
  days: CalendarDayDto[];
  repairRemaining: number;
  repairQuota: number;
  repairLookbackDays: number;
  repairEnabled: boolean;
  actualStreak: number;
  displayStreak: number;
  longest: number;
  totalActual: number;
  checkedInToday: boolean;
  todayRewardXp: number;
  nextMilestone: { days: number; remaining: number; bonusXp: number } | null;
}

async function lockAndAssertCheckInEligible(
  client: PoolClient,
  userId: string,
  now: Date,
): Promise<{ registeredAt: Date; status: string; verifiedAt: Date | null }> {
  const userRes = await client.query<{
    status: string;
    verified_at: Date | null;
    created_at: Date;
  }>(
    `SELECT "status", "verified_at", "created_at"
     FROM "users"
     WHERE "id" = $1
     FOR UPDATE`,
    [userId],
  );
  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }
  if (!user.verified_at) {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "请先完成邮箱验证后再签到" });
  }
  if (user.status !== "active") {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号处于受限、冻结或注销状态，暂不可签到" });
  }

  // 检查生效中的全站禁言/限制记录（忽略已撤销或仅限分区的限制）
  const resRes = await client.query<{ kind: string }>(
    `SELECT "kind"
     FROM "restrictions"
     WHERE "user_id" = $1
       AND "revoked_at" IS NULL
       AND "category_id" IS NULL
       AND "starts_at" <= $2
       AND ("ends_at" IS NULL OR "ends_at" > $2)
       AND "kind" IN ('mute', 'ban', 'suspend', 'freeze')
     LIMIT 1`,
    [userId, now],
  );
  if (resRes.rows[0]) {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "账号当前存在生效限制，暂不可签到" });
  }

  return {
    registeredAt: user.created_at,
    status: user.status,
    verifiedAt: user.verified_at,
  };
}

/**
 * 精确重算并回写用户的 actual_total、actual_streak、display_streak、longest、last_day。
 */
async function recomputeAndPersistStreaks(
  client: PoolClient,
  userId: string,
  todayDay: string,
  now: Date,
): Promise<{
  actualTotal: number;
  actualStreak: number;
  displayStreak: number;
  longest: number;
  lastDay: string | null;
}> {
  const histRes = await client.query<{ day: string; kind: "actual" | "repair" }>(
    `SELECT "day"::text, "kind" FROM "checkins" WHERE "user_id" = $1 ORDER BY "day" ASC`,
    [userId],
  );
  const stats = computeStreaks(histRes.rows, todayDay);

  await client.query(
    `UPDATE "growth_accounts"
     SET "actual_total" = $2,
         "actual_streak" = $3,
         "display_streak" = $4,
         "longest" = GREATEST("longest", $5),
         "last_day" = $6::date,
         "version" = "version" + 1,
         "updated_at" = $7
     WHERE "user_id" = $1`,
    [
      userId,
      String(stats.actualTotal),
      stats.actualStreak,
      stats.displayStreak,
      stats.longest,
      stats.lastDay,
      now,
    ],
  );

  const longestRes = await client.query<{ longest: number }>(
    `SELECT "longest" FROM "growth_accounts" WHERE "user_id" = $1`,
    [userId],
  );
  return {
    ...stats,
    longest: longestRes.rows[0]?.longest ?? stats.longest,
  };
}

/** 计算某个用户某段连续实签的起始日（用作 7/30 日奖励周期唯一键，每段连续周期仅触发一次）。 */
async function findActualStreakStartDay(
  client: PoolClient,
  userId: string,
  endDay: string,
  actualStreak: number,
): Promise<string> {
  void client;
  void userId;
  return addCalendarDays(endDay, -(Math.max(1, actualStreak) - 1));
}

/**
 * 执行每日实签（严禁客户端传实签日期）：
 * - 锁顺序：users FOR UPDATE → growth_accounts FOR UPDATE
 * - 唯一约束 (user_id, day) 兜底 + 事务锁串行，50 并发仅写 1 行、1 份奖励、1 任务事件
 * - 实签第 7/30 日分别实发 5+10=15 与 5+30=35 XP
 */
export async function performActualCheckIn(
  userId: string,
  options: { overrideNow?: Date } = {},
): Promise<CheckInReceiptDto> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.checkin) {
    throw new AppError("NOT_FOUND", { message: "签到功能暂未启用" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dbClock = await getDbClockAndDay(client, cfg.timezone);
    const now = options.overrideNow ?? dbClock.now;
    const todayDay = formatDayInTimeZone(now, cfg.timezone);
    const actionMonth = monthKeyOfDay(todayDay);

    // 1. 锁用户并核对资格
    await lockAndAssertCheckInEligible(client, userId, now);

    // 2. 锁成长账户
    const account = await ensureGrowthAccount(client, userId, {
      lock: true,
      showLevelDefault: cfg.showLevelDefault,
      joinRankingDefault: cfg.joinRankingDefault,
    });

    // 3. 幂等检查当天是否已签到
    const existingRes = await client.query<{
      kind: "actual" | "repair";
      outcome: Partial<CheckInReceiptDto> | null;
    }>(
      `SELECT "kind", "outcome"
       FROM "checkins"
       WHERE "user_id" = $1 AND "day" = $2::date`,
      [userId, todayDay],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      const outcome = existing.outcome ?? {};
      await client.query("COMMIT");
      return {
        day: todayDay,
        already: true,
        kind: existing.kind,
        xp: Number(outcome.xp ?? 0),
        streak: Number(outcome.streak ?? account.displayStreak),
        actualStreak: Number(outcome.actualStreak ?? account.actualStreak),
        totalActual: Number(outcome.totalActual ?? account.actualTotal),
        level: Number(outcome.level ?? account.level),
      };
    }

    const { revision } = await getPublishedLevelRules(client);

    // 4. 插入实签记录
    await client.query(
      `INSERT INTO "checkins"
         ("user_id", "day", "kind", "action_month", "outcome", "rules_revision", "created_at", "updated_at")
       VALUES ($1, $2::date, 'actual', $3, '{}'::jsonb, $4, $5, $5)`,
      [userId, todayDay, actionMonth, revision, now],
    );

    // 5. 精确重算连签（跨月、闰日自然相邻）
    const stats = await recomputeAndPersistStreaks(client, userId, todayDay, now);

    // 6. 发放基础实签 XP（不占 40 XP 贡献日上限）
    const baseXpRes = await grantXpEntry(client, {
      userId,
      sourceKey: `checkin:actual:${todayDay}`,
      kind: "checkin",
      rawXp: cfg.events.checkin,
      day: todayDay,
      reason: `每日签到（${todayDay}）`,
      rulesRevision: revision,
      now,
    });

    let totalGrantedXp = baseXpRes.delta;
    let milestoneBonus = 0;
    let finalLevel = baseXpRes.newLevel;
    let leveledUp = baseXpRes.leveledUp;

    // 7. 连续实签 7/30 日奖励（独立 source_key，每段连续周期各门槛只触发一次）
    const streakRewards: Array<{ threshold: number; bonus: number }> = [
      { threshold: 7, bonus: cfg.events.streak["7"] },
      { threshold: 30, bonus: cfg.events.streak["30"] },
    ];
    for (const sr of streakRewards) {
      if (stats.actualStreak === sr.threshold && sr.bonus > 0) {
        const cycleStart = await findActualStreakStartDay(client, userId, todayDay, stats.actualStreak);
        const bonusRes = await grantXpEntry(client, {
          userId,
          sourceKey: `checkin:streak:${sr.threshold}:${cycleStart}`,
          kind: "checkin_streak",
          rawXp: sr.bonus,
          day: todayDay,
          reason: `连续实签 ${sr.threshold} 天里程碑奖励`,
          rulesRevision: revision,
          now,
        });
        if (!bonusRes.duplicate) {
          totalGrantedXp += bonusRes.delta;
          milestoneBonus += bonusRes.delta;
          finalLevel = bonusRes.newLevel;
          leveledUp = leveledUp || bonusRes.leveledUp;
        }
      }
    }

    const receipt: CheckInReceiptDto = {
      day: todayDay,
      already: false,
      kind: "actual",
      xp: totalGrantedXp,
      streak: stats.displayStreak,
      actualStreak: stats.actualStreak,
      totalActual: stats.actualTotal,
      level: finalLevel,
      leveledUp,
      milestoneBonus,
    };

    // 更新 checkin outcome 快照（供重复请求幂等回放）
    await client.query(
      `UPDATE "checkins"
       SET "outcome" = $3::jsonb, "updated_at" = $4
       WHERE "user_id" = $1 AND "day" = $2::date`,
      [userId, todayDay, JSON.stringify(receipt), now],
    );

    // 8. 推进任务事件（仅实签触发）
    await recordTaskEvent(client, {
      userId,
      event: "check_today",
      eventKey: `checkin:actual:${todayDay}`,
      delta: 1,
      occurredDay: todayDay,
      timeZone: cfg.timezone,
      now,
    });
    await recordTaskEvent(client, {
      userId,
      event: "days_30",
      eventKey: `checkin:actual:${todayDay}`,
      delta: 1,
      occurredDay: todayDay,
      timeZone: cfg.timezone,
      now,
    });

    // 9. Outbox 事件
    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at", "created_at", "updated_at")
       VALUES ($1, 'checkin.recorded', $2, $3, $4::jsonb, 'pending', $5, $5, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `checkin.recorded:${userId}:${todayDay}`,
        userId,
        revision,
        JSON.stringify(receipt),
        now,
      ],
    );

    await client.query("COMMIT");
    return receipt;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 执行补签：
 * - 只允许补最近 lookbackDays（默认 7）个已结束站点自然日（允许跨月）
 * - 不能补注册前、实签日、已补签日、当天、未来、受限日
 * - 配额按操作月 action_month 计（默认每月 1 次免费）
 * - 只修 display_streak 与 longest；不补发 XP、不计 actual_total/actual_streak/签到榜/任务
 */
export async function performRepairCheckIn(
  userId: string,
  targetDay: string,
  options: { confirm: boolean; overrideNow?: Date },
): Promise<CheckInReceiptDto> {
  if (!options.confirm) {
    throw new AppError("VALIDATION_ERROR", { message: "补签需要确认「仅恢复连续记录，不补发奖励」" });
  }
  if (!isValidDateKey(targetDay)) {
    throw new AppError("DAY_OUT_OF_RANGE", { message: "日期格式不正确" });
  }

  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.checkin || !cfg.features.repair) {
    throw new AppError("FORBIDDEN", { message: "补签功能当前已关闭" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dbClock = await getDbClockAndDay(client, cfg.timezone);
    const now = options.overrideNow ?? dbClock.now;
    const todayDay = formatDayInTimeZone(now, cfg.timezone);
    const actionMonth = monthKeyOfDay(todayDay);

    // 1. 锁用户并核对资格
    const userInfo = await lockAndAssertCheckInEligible(client, userId, now);
    const registeredDay = formatDayInTimeZone(userInfo.registeredAt, cfg.timezone);

    // 2. 锁成长账户
    const account = await ensureGrowthAccount(client, userId, {
      lock: true,
      showLevelDefault: cfg.showLevelDefault,
      joinRankingDefault: cfg.joinRankingDefault,
    });

    // 3. 校验日期范围：只能补最近 lookbackDays 个已结束的站点日
    const daysAgo = diffCalendarDays(todayDay, targetDay);
    if (daysAgo <= 0) {
      throw new AppError("DAY_OUT_OF_RANGE", { message: "不能补签今天或未来的日期" });
    }
    if (daysAgo > cfg.repair.lookbackDays) {
      throw new AppError("DAY_OUT_OF_RANGE", {
        message: `仅支持补签最近 ${cfg.repair.lookbackDays} 个已结束的日期`,
      });
    }
    if (targetDay < registeredDay) {
      throw new AppError("DAY_OUT_OF_RANGE", { message: "不能补签注册日期之前的日期" });
    }

    // 4. 检查目标日是否被全站限制（与站点自然日区间有任何重叠且未撤销即视为受限日）
    const dayStart = startOfDayInTimeZone(targetDay, cfg.timezone);
    const dayEnd = startOfDayInTimeZone(addCalendarDays(targetDay, 1), cfg.timezone);
    const restrictedRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "restrictions"
       WHERE "user_id" = $1
         AND "revoked_at" IS NULL
         AND "category_id" IS NULL
         AND "kind" IN ('mute', 'ban', 'suspend', 'freeze')
         AND "starts_at" < $3
         AND ("ends_at" IS NULL OR "ends_at" > $2)
       LIMIT 1`,
      [userId, dayStart, dayEnd],
    );
    if (restrictedRes.rows[0]) {
      throw new AppError("DAY_OUT_OF_RANGE", { message: "该日期账号处于受限状态，不可补签" });
    }

    // 5. 检查目标日是否已存在签到记录（实签或已补签）
    const dupRes = await client.query<{ kind: "actual" | "repair" }>(
      `SELECT "kind" FROM "checkins" WHERE "user_id" = $1 AND "day" = $2::date`,
      [userId, targetDay],
    );
    if (dupRes.rows[0]) {
      throw new AppError("DAY_OUT_OF_RANGE", {
        message: dupRes.rows[0].kind === "actual" ? "该日期已完成实签，无需补签" : "该日期已补签",
      });
    }

    // 6. 检查操作月补签配额（跨月补上月缺口计入当前操作月）
    const quotaRes = await client.query<{ used: string }>(
      `SELECT COUNT(*)::text AS used
       FROM "checkins"
       WHERE "user_id" = $1 AND "action_month" = $2 AND "kind" = 'repair'`,
      [userId, actionMonth],
    );
    const usedInMonth = Number(quotaRes.rows[0]?.used ?? "0");
    if (usedInMonth >= cfg.repair.monthlyQuota) {
      throw new AppError("REPAIR_QUOTA_USED", {
        message: `本月补签配额（${cfg.repair.monthlyQuota} 次）已用完`,
      });
    }

    const { revision, rules } = await getPublishedLevelRules(client);

    // 7. 写入补签记录（绝不写 xp_entries，绝不触发任务事件）
    await client.query(
      `INSERT INTO "checkins"
         ("user_id", "day", "kind", "action_month", "outcome", "rules_revision", "created_at", "updated_at")
       VALUES ($1, $2::date, 'repair', $3, '{}'::jsonb, $4, $5, $5)`,
      [userId, targetDay, actionMonth, revision, now],
    );

    // 8. 精确重算展示连签与最长连签（actual_total、actual_streak 不变）
    const stats = await recomputeAndPersistStreaks(client, userId, todayDay, now);
    const computedLevel = computeLevelProgress(account.xp, rules).level;

    const receipt: CheckInReceiptDto = {
      day: targetDay,
      already: false,
      kind: "repair",
      xp: 0,
      streak: stats.displayStreak,
      actualStreak: stats.actualStreak,
      totalActual: stats.actualTotal,
      level: computedLevel,
      milestoneBonus: 0,
    };

    await client.query(
      `UPDATE "checkins"
       SET "outcome" = $3::jsonb, "updated_at" = $4
       WHERE "user_id" = $1 AND "day" = $2::date`,
      [userId, targetDay, JSON.stringify(receipt), now],
    );

    await client.query("COMMIT");
    return receipt;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 读取指定自然月的签到日历（默认当前站点月）。
 */
export async function getCheckInCalendar(
  userId: string,
  month?: string,
  options: { overrideNow?: Date } = {},
): Promise<CheckInCalendarDto> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  const dbClock = await getDbClockAndDay(pool, cfg.timezone);
  const now = options.overrideNow ?? dbClock.now;
  const todayDay = formatDayInTimeZone(now, cfg.timezone);
  const currentMonth = monthKeyOfDay(todayDay);
  const targetMonth = month && isValidMonthKey(month) ? month : currentMonth;

  const [userRes, accountRes, monthRowsRes, usedRepairRes, restrictRes] = await Promise.all([
    pool.query<{ created_at: Date }>(
      `SELECT "created_at" FROM "users" WHERE "id" = $1`,
      [userId],
    ),
    pool.query<{
      actual_total: string;
      actual_streak: number;
      display_streak: number;
      longest: number;
    }>(
      `SELECT "actual_total"::text, "actual_streak", "display_streak", "longest"
       FROM "growth_accounts"
       WHERE "user_id" = $1`,
      [userId],
    ),
    pool.query<{ day: string; kind: "actual" | "repair" }>(
      `SELECT "day"::text, "kind"
       FROM "checkins"
       WHERE "user_id" = $1`,
      [userId],
    ),
    pool.query<{ used: string }>(
      `SELECT COUNT(*)::text AS used
       FROM "checkins"
       WHERE "user_id" = $1 AND "action_month" = $2 AND "kind" = 'repair'`,
      [userId, currentMonth],
    ),
    pool.query<{ starts_at: Date; ends_at: Date | null }>(
      `SELECT "starts_at", "ends_at"
       FROM "restrictions"
       WHERE "user_id" = $1
         AND "revoked_at" IS NULL
         AND "category_id" IS NULL
         AND "kind" IN ('mute', 'ban', 'suspend', 'freeze')`,
      [userId],
    ),
  ]);

  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }
  const registeredDay = formatDayInTimeZone(user.created_at, cfg.timezone);
  const recordByDay = new Map(monthRowsRes.rows.map((r) => [r.day, r.kind]));
  const usedRepair = Number(usedRepairRes.rows[0]?.used ?? "0");
  const repairRemaining = cfg.features.repair
    ? Math.max(0, cfg.repair.monthlyQuota - usedRepair)
    : 0;

  const isDayLocked = (day: string): boolean => {
    const start = startOfDayInTimeZone(day, cfg.timezone).getTime();
    const end = startOfDayInTimeZone(addCalendarDays(day, 1), cfg.timezone).getTime();
    return restrictRes.rows.some((r) => {
      const rStart = r.starts_at.getTime();
      const rEnd = r.ends_at ? r.ends_at.getTime() : Number.POSITIVE_INFINITY;
      return rStart < end && rEnd > start;
    });
  };

  const monthDays = listDaysInMonth(targetMonth);
  const days: CalendarDayDto[] = monthDays.map((day) => {
    const rec = recordByDay.get(day);
    if (rec === "actual") {
      return { day, kind: "actual", canRepair: false };
    }
    if (rec === "repair") {
      return { day, kind: "repair", canRepair: false, reason: "已补签" };
    }
    if (day === todayDay) {
      return { day, kind: "today", canRepair: false };
    }
    if (day > todayDay) {
      return { day, kind: "future", canRepair: false };
    }
    if (day < registeredDay) {
      return { day, kind: "locked", canRepair: false, reason: "注册前" };
    }
    if (isDayLocked(day)) {
      return { day, kind: "locked", canRepair: false, reason: "账号受限日" };
    }
    const daysAgo = diffCalendarDays(todayDay, day);
    const inWindow = daysAgo >= 1 && daysAgo <= cfg.repair.lookbackDays;
    if (!inWindow) {
      return {
        day,
        kind: "missed",
        canRepair: false,
        reason: `已超出近 ${cfg.repair.lookbackDays} 日补签窗口`,
      };
    }
    if (!cfg.features.repair) {
      return { day, kind: "missed", canRepair: false, reason: "补签暂未开启" };
    }
    if (repairRemaining <= 0) {
      return { day, kind: "missed", canRepair: false, reason: "本月补签次数已用完" };
    }
    return { day, kind: "missed", canRepair: true, reason: "可补签（不补发奖励）" };
  });

  // 实时计算连签展示，防止漏签完整一天后读到陈旧计数
  const liveStats = computeStreaks(monthRowsRes.rows, todayDay);
  const storedLongest = accountRes.rows[0]?.longest ?? 0;
  const longest = Math.max(storedLongest, liveStats.longest);

  const nextMilestone =
    liveStats.actualStreak < 7
      ? { days: 7, remaining: 7 - liveStats.actualStreak, bonusXp: cfg.events.streak["7"] }
      : liveStats.actualStreak < 30
        ? { days: 30, remaining: 30 - liveStats.actualStreak, bonusXp: cfg.events.streak["30"] }
        : null;

  return {
    month: targetMonth,
    todayDay,
    timezone: cfg.timezone,
    days,
    repairRemaining,
    repairQuota: cfg.repair.monthlyQuota,
    repairLookbackDays: cfg.repair.lookbackDays,
    repairEnabled: cfg.features.repair,
    actualStreak: liveStats.actualStreak,
    displayStreak: liveStats.displayStreak,
    longest,
    totalActual: liveStats.actualTotal,
    checkedInToday: recordByDay.has(todayDay),
    todayRewardXp: cfg.events.checkin,
    nextMilestone,
  };
}
