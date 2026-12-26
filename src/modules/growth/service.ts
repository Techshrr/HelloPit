import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { getDefaultSection, PgSiteRepository, SiteSettingsService } from "@/modules/site";
import {
  capContributionXp,
  computeLevelProgress,
  formatDayInTimeZone,
  isContributionXpKind,
  type ComputedLevelProgress,
  type GrowthEventsConfig,
  type LevelRuleItem,
} from "./rules";

type Queryable = Pool | PoolClient;

export type XpEntryKind =
  | "checkin"
  | "checkin_streak"
  | "topic"
  | "like"
  | "accepted"
  | "task"
  | "reversal"
  | "adjustment";

export interface GrowthRuntimeConfig {
  timezone: string;
  features: {
    growth: boolean;
    checkin: boolean;
    repair: boolean;
    tasks: boolean;
    rankings: boolean;
  };
  events: GrowthEventsConfig;
  repair: {
    monthlyQuota: number;
    lookbackDays: number;
  };
  showLevelDefault: boolean;
  joinRankingDefault: boolean;
  rankRefreshMinutes: number;
}

export async function getGrowthRuntimeConfig(): Promise<GrowthRuntimeConfig> {
  const settingsService = new SiteSettingsService(new PgSiteRepository(getAppPool()));
  const [siteRes, featuresRes, growthRes] = await Promise.all([
    settingsService.getEffectiveSection("site"),
    settingsService.getEffectiveSection("features"),
    settingsService.getEffectiveSection("growth"),
  ]);

  return {
    timezone: siteRes.values.timezone || "Asia/Shanghai",
    features: {
      growth: featuresRes.values.growth,
      checkin: featuresRes.values.checkin,
      repair: featuresRes.values.repair,
      tasks: featuresRes.values.tasks,
      rankings: featuresRes.values.rankings,
    },
    events: growthRes.values.events,
    repair: growthRes.values.repair,
    showLevelDefault: growthRes.values.showLevel,
    joinRankingDefault: growthRes.values.joinRanking,
    rankRefreshMinutes: growthRes.values.rankRefreshMinutes,
  };
}

/** 从 PG 读取服务器数据库当前时钟与站点自然日。 */
export async function getDbClockAndDay(
  db: Queryable,
  timeZone: string,
): Promise<{ now: Date; day: string }> {
  const res = await db.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const now = res.rows[0]?.db_now ?? new Date();
  return { now, day: formatDayInTimeZone(now, timeZone) };
}

/** 从已发布 level_rules 读取指定或最新 revision；空表回退 settings.json 默认值。 */
export async function getPublishedLevelRules(
  db: Queryable = getAppPool(),
  revision?: string,
): Promise<{ revision: string; rules: LevelRuleItem[] }> {
  let targetRevision = revision;
  if (!targetRevision) {
    const maxRes = await db.query<{ max_rev: string | null }>(
      `SELECT max("revision")::text AS max_rev FROM "level_rules"`,
    );
    targetRevision = maxRes.rows[0]?.max_rev ?? undefined;
  }

  if (targetRevision) {
    const rowsRes = await db.query<{
      level: number;
      name: string;
      min_xp: string;
      benefits: unknown;
      icon: string;
      color: string;
    }>(
      `SELECT "level", "name", "min_xp"::text, "benefits", "icon", "color"
       FROM "level_rules"
       WHERE "revision" = $1
       ORDER BY "level" ASC`,
      [targetRevision],
    );
    if (rowsRes.rows.length > 0) {
      const rules: LevelRuleItem[] = rowsRes.rows.map((r) => ({
        level: r.level,
        name: r.name,
        minXp: Number(r.min_xp),
        benefits: r.benefits as LevelRuleItem["benefits"],
        icon: r.icon as LevelRuleItem["icon"],
        color: r.color,
      }));
      return { revision: targetRevision, rules };
    }
  }

  const fallback = getDefaultSection("growth").levels;
  return { revision: "1", rules: fallback };
}

export interface GrowthAccountRow {
  id: string;
  userId: string;
  xp: number;
  level: number;
  rulesRevision: string;
  actualTotal: number;
  actualStreak: number;
  displayStreak: number;
  longest: number;
  lastDay: string | null;
  showLevel: boolean;
  joinRanking: boolean;
  signature: string | null;
  pins: string[];
  frame: string | null;
  version: number;
}

function mapGrowthAccount(row: {
  id: string;
  user_id: string;
  xp: string;
  level: number;
  rules_revision: string;
  actual_total: string;
  actual_streak: number;
  display_streak: number;
  longest: number;
  last_day: string | null;
  show_level: boolean;
  join_ranking: boolean;
  signature: string | null;
  pins: unknown;
  frame: string | null;
  version: string;
}): GrowthAccountRow {
  return {
    id: row.id,
    userId: row.user_id,
    xp: Number(row.xp),
    level: row.level,
    rulesRevision: row.rules_revision,
    actualTotal: Number(row.actual_total),
    actualStreak: row.actual_streak,
    displayStreak: row.display_streak,
    longest: row.longest,
    lastDay: row.last_day,
    showLevel: row.show_level,
    joinRanking: row.join_ranking,
    signature: row.signature,
    pins: Array.isArray(row.pins)
      ? row.pins.filter((p): p is string => typeof p === "string").slice(0, 5)
      : [],
    frame: row.frame,
    version: Number(row.version),
  };
}

const GROWTH_ACCOUNT_SELECT = `
  "id"::text,
  "user_id"::text,
  "xp"::text,
  "level",
  "rules_revision"::text,
  "actual_total"::text,
  "actual_streak",
  "display_streak",
  "longest",
  "last_day"::text,
  "show_level",
  "join_ranking",
  "signature",
  "pins",
  "frame",
  "version"::text
`;

/**
 * 幂等确保成长账户存在；若在事务中调用且 lock=true，则加 FOR UPDATE 行锁。
 */
export async function ensureGrowthAccount(
  db: Queryable,
  userId: string,
  options: { lock?: boolean; showLevelDefault?: boolean; joinRankingDefault?: boolean } = {},
): Promise<GrowthAccountRow> {
  const showLevelDefault = options.showLevelDefault ?? true;
  const joinRankingDefault = showLevelDefault ? (options.joinRankingDefault ?? false) : false;

  const lockSql = options.lock ? " FOR UPDATE" : "";
  const existing = await db.query(
    `SELECT ${GROWTH_ACCOUNT_SELECT} FROM "growth_accounts" WHERE "user_id" = $1${lockSql}`,
    [userId],
  );
  if (existing.rows[0]) {
    return mapGrowthAccount(existing.rows[0]);
  }

  const { revision } = await getPublishedLevelRules(db);
  await db.query(
    `INSERT INTO "growth_accounts"
       ("user_id", "xp", "level", "rules_revision", "show_level", "join_ranking")
     VALUES ($1, 0, 1, $2, $3, $4)
     ON CONFLICT ("user_id") DO NOTHING`,
    [userId, revision, showLevelDefault, joinRankingDefault],
  );

  const reloaded = await db.query(
    `SELECT ${GROWTH_ACCOUNT_SELECT} FROM "growth_accounts" WHERE "user_id" = $1${lockSql}`,
    [userId],
  );
  if (!reloaded.rows[0]) {
    throw new AppError("INTERNAL_ERROR", { message: "无法初始化成长账户" });
  }
  return mapGrowthAccount(reloaded.rows[0]);
}

export interface GrantXpParams {
  userId: string;
  sourceKey: string;
  kind: Exclude<XpEntryKind, "reversal">;
  rawXp: number;
  day: string;
  reason: string;
  rulesRevision?: string;
  caseId?: string | null;
  eventsConfig?: GrowthEventsConfig;
  now?: Date;
}

export interface GrantXpResult {
  duplicate: boolean;
  entryId: string;
  delta: number;
  previousXp: number;
  newXp: number;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  reason: string;
}

/**
 * 在已有事务中向不可变账本写入一条 XP 奖励（调用方已开事务）。
 * - 先锁 growth_accounts，串行检查当日贡献上限（仅 topic/like/accepted 计入 40 XP 上限）
 * - 唯一键 (user_id, source_key) 防重：重复投递直接返回原行（duplicate=true）
 * - 跨级时同事务写 outbox(level.changed)
 */
export async function grantXpEntry(
  client: PoolClient,
  params: GrantXpParams,
): Promise<GrantXpResult> {
  const account = await ensureGrowthAccount(client, params.userId, { lock: true });
  const { revision, rules } = await getPublishedLevelRules(client, params.rulesRevision);
  const now = params.now ?? new Date();

  // 业务唯一键幂等防重
  const dupRes = await client.query<{
    id: string;
    delta: number;
    reason: string;
  }>(
    `SELECT "id"::text, "delta", "reason"
     FROM "xp_entries"
     WHERE "user_id" = $1 AND "source_key" = $2`,
    [params.userId, params.sourceKey],
  );
  if (dupRes.rows[0]) {
    return {
      duplicate: true,
      entryId: dupRes.rows[0].id,
      delta: dupRes.rows[0].delta,
      previousXp: account.xp,
      newXp: account.xp,
      previousLevel: account.level,
      newLevel: account.level,
      leveledUp: false,
      reason: dupRes.rows[0].reason,
    };
  }

  let delta = Math.trunc(params.rawXp);
  let reason = params.reason;

  // 自然贡献类：严格按当日已入净额（含原行，不因撤销重开额度）与次数上限截断
  if (isContributionXpKind(params.kind)) {
    const cfg = params.eventsConfig ?? getDefaultSection("growth").events;
    const statsRes = await client.query<{
      total_granted: string;
      item_count: string;
    }>(
      `SELECT
         COALESCE(SUM(CASE WHEN "kind" IN ('topic', 'like', 'accepted') THEN "delta" ELSE 0 END), 0)::text AS total_granted,
         COUNT(*) FILTER (WHERE "kind" = $3 AND "delta" > 0)::text AS item_count
       FROM "xp_entries"
       WHERE "user_id" = $1 AND "day" = $2::date`,
      [params.userId, params.day, params.kind],
    );
    const alreadyContributed = Number(statsRes.rows[0]?.total_granted ?? "0");
    const itemCountToday = Number(statsRes.rows[0]?.item_count ?? "0");

    const itemMaxCount =
      params.kind === "topic"
        ? cfg.topic.cap
        : params.kind === "like"
          ? cfg.like.cap
          : cfg.accepted.cap;

    const capped = capContributionXp({
      rawXp: delta,
      dailyCap: cfg.dailyContributionCap,
      alreadyContributedToday: alreadyContributed,
      itemCountToday,
      itemMaxCount,
    });
    delta = capped.grantedXp;
    if (capped.reasonSuffix) {
      reason = `${reason}（${capped.reasonSuffix}）`;
    }
  } else if (params.kind === "adjustment") {
    if (delta === 0 || Math.abs(delta) > 1000) {
      throw new AppError("VALIDATION_ERROR", { message: "人工调整单次绝对值须为 1–1000" });
    }
    if (delta < 0 && Math.max(0, account.xp) + delta < 0) {
      throw new AppError("VALIDATION_ERROR", { message: "人工扣减不得超过当前可用 XP" });
    }
  } else if (delta < 0) {
    throw new AppError("VALIDATION_ERROR", { message: "奖励分值不得为负" });
  }

  const insertRes = await client.query<{ id: string }>(
    `INSERT INTO "xp_entries"
       ("user_id", "source_key", "kind", "delta", "day", "reason", "revision", "previous_id", "case_id", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5::date, $6, $7, NULL, $8, $9, $9)
     RETURNING "id"::text`,
    [
      params.userId,
      params.sourceKey,
      params.kind,
      delta,
      params.day,
      reason,
      revision,
      params.caseId ?? null,
      now,
    ],
  );
  const entryId = insertRes.rows[0]!.id;

  const newXp = account.xp + delta;
  const computed = computeLevelProgress(newXp, rules);
  const newLevel = computed.level;

  await client.query(
    `UPDATE "growth_accounts"
     SET "xp" = $2,
         "level" = $3,
         "rules_revision" = $4,
         "version" = "version" + 1,
         "updated_at" = $5
     WHERE "user_id" = $1`,
    [params.userId, String(newXp), newLevel, revision, now],
  );

  if (newLevel !== account.level) {
    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at", "created_at", "updated_at")
       VALUES ($1, 'level.changed', $2, $3, $4::jsonb, 'pending', $5, $5, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `level.changed:${params.userId}:${entryId}`,
        params.userId,
        revision,
        JSON.stringify({
          userId: params.userId,
          entryId,
          previousLevel: account.level,
          newLevel,
          xp: Math.max(0, newXp),
        }),
        now,
      ],
    );
  }

  return {
    duplicate: false,
    entryId,
    delta,
    previousXp: account.xp,
    newXp,
    previousLevel: account.level,
    newLevel,
    leveledUp: newLevel > account.level,
    reason,
  };
}

export interface ReverseXpParams {
  userId: string;
  originalSourceKey: string;
  reversalSourceKey: string;
  reason: string;
  caseId?: string | null;
  now?: Date;
}

export interface ReverseXpResult {
  duplicate: boolean;
  found: boolean;
  entryId: string | null;
  previousEntryId: string | null;
  delta: number;
  newXp: number;
  newLevel: number;
}

/**
 * 冲正原账目：
 * - 不修改原行，插入反向行引用 previous_id
 * - 最多冲回原行实发值（例如当日截断实发 2 XP，撤销只冲 -2 XP）
 * - 归属原行 day（保证榜单按原周期冲正，且不重开当日 40 XP 额度）
 */
export async function reverseXpEntry(
  client: PoolClient,
  params: ReverseXpParams,
): Promise<ReverseXpResult> {
  const account = await ensureGrowthAccount(client, params.userId, { lock: true });
  const now = params.now ?? new Date();

  const dupRes = await client.query<{ id: string; delta: number; previous_id: string | null }>(
    `SELECT "id"::text, "delta", "previous_id"::text
     FROM "xp_entries"
     WHERE "user_id" = $1 AND "source_key" = $2`,
    [params.userId, params.reversalSourceKey],
  );
  if (dupRes.rows[0]) {
    return {
      duplicate: true,
      found: true,
      entryId: dupRes.rows[0].id,
      previousEntryId: dupRes.rows[0].previous_id,
      delta: dupRes.rows[0].delta,
      newXp: account.xp,
      newLevel: account.level,
    };
  }

  const origRes = await client.query<{
    id: string;
    delta: number;
    day: string;
    revision: string;
  }>(
    `SELECT "id"::text, "delta", "day"::text, "revision"::text
     FROM "xp_entries"
     WHERE "user_id" = $1 AND "source_key" = $2`,
    [params.userId, params.originalSourceKey],
  );
  const orig = origRes.rows[0];
  if (!orig) {
    return {
      duplicate: false,
      found: false,
      entryId: null,
      previousEntryId: null,
      delta: 0,
      newXp: account.xp,
      newLevel: account.level,
    };
  }

  // 检查原行已冲正总额，防止超冲
  const alreadyRevRes = await client.query<{ rev_sum: string }>(
    `SELECT COALESCE(SUM("delta"), 0)::text AS rev_sum
     FROM "xp_entries"
     WHERE "previous_id" = $1`,
    [orig.id],
  );
  const alreadyReversed = Number(alreadyRevRes.rows[0]?.rev_sum ?? "0");
  const netRemaining = orig.delta + alreadyReversed;

  if (netRemaining <= 0) {
    return {
      duplicate: false,
      found: true,
      entryId: null,
      previousEntryId: orig.id,
      delta: 0,
      newXp: account.xp,
      newLevel: account.level,
    };
  }

  const revDelta = -netRemaining;
  const insertRes = await client.query<{ id: string }>(
    `INSERT INTO "xp_entries"
       ("user_id", "source_key", "kind", "delta", "day", "reason", "revision", "previous_id", "case_id", "created_at", "updated_at")
     VALUES ($1, $2, 'reversal', $3, $4::date, $5, $6, $7, $8, $9, $9)
     RETURNING "id"::text`,
    [
      params.userId,
      params.reversalSourceKey,
      revDelta,
      orig.day,
      params.reason,
      orig.revision,
      orig.id,
      params.caseId ?? null,
      now,
    ],
  );
  const entryId = insertRes.rows[0]!.id;

  const { revision, rules } = await getPublishedLevelRules(client);
  const newXp = account.xp + revDelta;
  const computed = computeLevelProgress(newXp, rules);

  await client.query(
    `UPDATE "growth_accounts"
     SET "xp" = $2,
         "level" = $3,
         "rules_revision" = $4,
         "version" = "version" + 1,
         "updated_at" = $5
     WHERE "user_id" = $1`,
    [params.userId, String(newXp), computed.level, revision, now],
  );

  await client.query(
    `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at", "created_at", "updated_at")
     VALUES ($1, 'reward.reversed', $2, $3, $4::jsonb, 'pending', $5, $5, $5)
     ON CONFLICT ("event_key") DO NOTHING`,
    [
      `reward.reversed:${params.userId}:${entryId}`,
      params.userId,
      revision,
      JSON.stringify({
        userId: params.userId,
        entryId,
        previousEntryId: orig.id,
        delta: revDelta,
        newXp,
        newLevel: computed.level,
      }),
      now,
    ],
  );

  return {
    duplicate: false,
    found: true,
    entryId,
    previousEntryId: orig.id,
    delta: revDelta,
    newXp,
    newLevel: computed.level,
  };
}

/** 核对 growth_accounts.xp 投影与 xp_entries 流水合计一致性。 */
export async function reconcileGrowthAccount(
  userId: string,
  db: Queryable = getAppPool(),
): Promise<{ ok: boolean; accountXp: number; ledgerSum: number; diff: number }> {
  const accRes = await db.query<{ xp: string }>(
    `SELECT "xp"::text FROM "growth_accounts" WHERE "user_id" = $1`,
    [userId],
  );
  const sumRes = await db.query<{ total: string }>(
    `SELECT COALESCE(SUM("delta"), 0)::text AS total FROM "xp_entries" WHERE "user_id" = $1`,
    [userId],
  );
  const accountXp = Number(accRes.rows[0]?.xp ?? "0");
  const ledgerSum = Number(sumRes.rows[0]?.total ?? "0");
  return {
    ok: accountXp === ledgerSum,
    accountXp,
    ledgerSum,
    diff: accountXp - ledgerSum,
  };
}

export interface MaturedEventInput {
  userId: string;
  eventId: string;
  kind: "topic" | "like" | "accepted";
  sourceKey: string;
  maturedAt: Date;
  reason: string;
}

/**
 * 24h 成熟事件批处理（严格按 maturedAt ASC、eventId ASC 排序串行入账）。
 */
export async function processMaturedContributionEvents(
  events: ReadonlyArray<MaturedEventInput>,
  options: { timeZone?: string; eventsConfig?: GrowthEventsConfig } = {},
): Promise<GrantXpResult[]> {
  const cfg = options.eventsConfig ?? (await getGrowthRuntimeConfig()).events;
  const timeZone = options.timeZone ?? (await getGrowthRuntimeConfig()).timezone;

  const sorted = [...events].sort((a, b) => {
    const tDiff = a.maturedAt.getTime() - b.maturedAt.getTime();
    if (tDiff !== 0) return tDiff;
    return a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0;
  });

  const results: GrantXpResult[] = [];
  const pool = getAppPool();

  for (const ev of sorted) {
    const rawXp =
      ev.kind === "topic"
        ? cfg.topic.xp
        : ev.kind === "like"
          ? cfg.like.xp
          : cfg.accepted.xp;
    const day = formatDayInTimeZone(ev.maturedAt, timeZone);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await grantXpEntry(client, {
        userId: ev.userId,
        sourceKey: ev.sourceKey,
        kind: ev.kind,
        rawXp,
        day,
        reason: ev.reason,
        eventsConfig: cfg,
        now: ev.maturedAt,
      });
      await client.query("COMMIT");
      results.push(res);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return results;
}

export interface GrowthOverviewDto {
  xp: number;
  level: number;
  levelName: string;
  nextLevelXp: number | null;
  xpToNext: number;
  progressPercent: number;
  isMaxLevel: boolean;
  todayXp: number;
  todayContributionXp: number;
  dailyContributionCap: number;
  todayBreakdown: {
    checkin: number;
    topic: number;
    like: number;
    accepted: number;
    task: number;
    other: number;
  };
  benefits: LevelRuleItem["benefits"];
  showLevel: boolean;
  joinRanking: boolean;
  rulesRevision: string;
  displayName: string;
  avatarUrl: string | null;
  username: string;
  timezone: string;
  todayDay: string;
  reconcileOk: boolean;
}

export async function getGrowthOverview(userId: string): Promise<GrowthOverviewDto> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  const { day: todayDay } = await getDbClockAndDay(pool, cfg.timezone);

  const client = await pool.connect();
  let account: GrowthAccountRow;
  try {
    await client.query("BEGIN");
    account = await ensureGrowthAccount(client, userId, {
      showLevelDefault: cfg.showLevelDefault,
      joinRankingDefault: cfg.joinRankingDefault,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const [{ revision, rules }, userRes, todayRes, reconcile] = await Promise.all([
    getPublishedLevelRules(pool),
    pool.query<{ username: string; display_name: string; avatar_id: string | null }>(
      `SELECT "username", "display_name", "avatar_id"::text FROM "users" WHERE "id" = $1`,
      [userId],
    ),
    pool.query<{ kind: string; total: string }>(
      `SELECT "kind", COALESCE(SUM("delta"), 0)::text AS total
       FROM "xp_entries"
       WHERE "user_id" = $1 AND "day" = $2::date
       GROUP BY "kind"`,
      [userId, todayDay],
    ),
    reconcileGrowthAccount(userId, pool),
  ]);

  const user = userRes.rows[0];
  if (!user) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }

  const progress: ComputedLevelProgress = computeLevelProgress(account.xp, rules);
  const breakdown = {
    checkin: 0,
    topic: 0,
    like: 0,
    accepted: 0,
    task: 0,
    other: 0,
  };
  let todayXp = 0;
  let todayContributionXp = 0;

  for (const r of todayRes.rows) {
    const val = Number(r.total);
    todayXp += val;
    if (r.kind === "checkin" || r.kind === "checkin_streak") breakdown.checkin += val;
    else if (r.kind === "topic") {
      breakdown.topic += val;
      todayContributionXp += Math.max(0, val);
    } else if (r.kind === "like") {
      breakdown.like += val;
      todayContributionXp += Math.max(0, val);
    } else if (r.kind === "accepted") {
      breakdown.accepted += val;
      todayContributionXp += Math.max(0, val);
    } else if (r.kind === "task") breakdown.task += val;
    else breakdown.other += val;
  }

  return {
    xp: progress.effectiveXp,
    level: progress.level,
    levelName: progress.levelName,
    nextLevelXp: progress.nextLevelXp,
    xpToNext: progress.xpToNext,
    progressPercent: progress.progressPercent,
    isMaxLevel: progress.isMaxLevel,
    todayXp: Math.max(0, todayXp),
    todayContributionXp,
    dailyContributionCap: cfg.events.dailyContributionCap,
    todayBreakdown: breakdown,
    benefits: progress.benefits,
    showLevel: account.showLevel,
    joinRanking: account.joinRanking,
    rulesRevision: revision,
    displayName: user.display_name,
    avatarUrl: user.avatar_id ? `/api/uploads/${user.avatar_id}` : null,
    username: user.username,
    timezone: cfg.timezone,
    todayDay,
    reconcileOk: reconcile.ok,
  };
}

export interface XpHistoryItem {
  id: string;
  sourceKey: string;
  kind: string;
  category: "reward" | "reversal" | "adjustment";
  delta: number;
  day: string;
  reason: string;
  previousId: string | null;
  caseId: string | null;
  createdAt: string;
}

export async function getGrowthHistory(
  userId: string,
  params: { page?: number; pageSize?: number; kind?: "reward" | "reversal" | "adjustment" } = {},
): Promise<{ items: XpHistoryItem[]; page: number; pageSize: number; hasMore: boolean; total: number }> {
  const pool = getAppPool();
  const page = Math.max(1, Math.min(10_000, params.page ?? 1));
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  let whereClause = `WHERE "user_id" = $1`;
  const values: unknown[] = [userId];
  if (params.kind === "reversal") {
    whereClause += ` AND "kind" = 'reversal'`;
  } else if (params.kind === "adjustment") {
    whereClause += ` AND "kind" = 'adjustment'`;
  } else if (params.kind === "reward") {
    whereClause += ` AND "kind" NOT IN ('reversal', 'adjustment')`;
  }

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM "xp_entries" ${whereClause}`,
      values,
    ),
    pool.query<{
      id: string;
      source_key: string;
      kind: string;
      delta: number;
      day: string;
      reason: string;
      previous_id: string | null;
      case_id: string | null;
      created_at: Date;
    }>(
      `SELECT
         "id"::text,
         "source_key",
         "kind",
         "delta",
         "day"::text,
         "reason",
         "previous_id"::text,
         "case_id"::text,
         "created_at"
       FROM "xp_entries"
       ${whereClause}
       ORDER BY "day" DESC, "created_at" DESC, "id" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: XpHistoryItem[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    sourceKey: r.source_key,
    kind: r.kind,
    category:
      r.kind === "reversal"
        ? "reversal"
        : r.kind === "adjustment"
          ? "adjustment"
          : "reward",
    delta: r.delta,
    day: r.day,
    reason: r.reason,
    previousId: r.previous_id,
    caseId: r.case_id,
    createdAt: r.created_at.toISOString(),
  }));

  return { items, page, pageSize, hasMore, total };
}

export async function getPublicLevelsList(): Promise<{
  revision: string;
  items: LevelRuleItem[];
}> {
  const { revision, rules } = await getPublishedLevelRules(getAppPool());
  return { revision, items: rules };
}

/**
 * 更新成长展示与参榜隐私开关：
 * 严格保证 showLevel=false 时强制 joinRanking=false。
 */
export async function updateGrowthVisibility(
  userId: string,
  input: { showLevel: boolean; joinRanking: boolean },
): Promise<{ ok: true; showLevel: boolean; joinRanking: boolean }> {
  const effectiveShowLevel = Boolean(input.showLevel);
  const effectiveJoinRanking = effectiveShowLevel ? Boolean(input.joinRanking) : false;

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    await ensureGrowthAccount(client, userId, { lock: true });
    await client.query(
      `UPDATE "growth_accounts"
       SET "show_level" = $2,
           "join_ranking" = $3,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "user_id" = $1`,
      [userId, effectiveShowLevel, effectiveJoinRanking],
    );
    await client.query("COMMIT");
    return {
      ok: true,
      showLevel: effectiveShowLevel,
      joinRanking: effectiveJoinRanking,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface MemberGrowthCardData {
  level: number;
  levelName: string;
  xp: number;
  nextLevelXp: number | null;
  progressPercent: number;
  isMaxLevel: boolean;
  checkedInToday: boolean;
  displayStreak: number;
  claimableTasks: number;
}

/** 供首页右侧 MemberGrowthCard 使用的轻量只读汇总。 */
export async function getMemberGrowthCardData(userId: string): Promise<MemberGrowthCardData> {
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  const { day: todayDay } = await getDbClockAndDay(pool, cfg.timezone);

  const [accRes, rulesRes, checkinRes, taskRes] = await Promise.all([
    pool.query<{ xp: string; level: number; display_streak: number }>(
      `SELECT "xp"::text, "level", "display_streak"
       FROM "growth_accounts"
       WHERE "user_id" = $1`,
      [userId],
    ),
    getPublishedLevelRules(pool),
    pool.query<{ id: string }>(
      `SELECT "id"::text FROM "checkins" WHERE "user_id" = $1 AND "day" = $2::date`,
      [userId, todayDay],
    ),
    pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM "task_instances"
       WHERE "user_id" = $1 AND "state" = 'claimable'
         AND ("expires_at" IS NULL OR "expires_at" > now())`,
      [userId],
    ),
  ]);

  const rawXp = Number(accRes.rows[0]?.xp ?? "0");
  const computed = computeLevelProgress(rawXp, rulesRes.rules);

  return {
    level: computed.level,
    levelName: computed.levelName,
    xp: computed.effectiveXp,
    nextLevelXp: computed.nextLevelXp,
    progressPercent: computed.progressPercent,
    isMaxLevel: computed.isMaxLevel,
    checkedInToday: Boolean(checkinRes.rows[0]),
    displayStreak: accRes.rows[0]?.display_streak ?? 0,
    claimableTasks: Number(taskRes.rows[0]?.cnt ?? "0"),
  };
}
