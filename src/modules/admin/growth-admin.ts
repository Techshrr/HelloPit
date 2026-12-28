import type { RankingBoard, RankingPeriod } from "@/contracts/growth";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import {
  computeLevelProgress,
  getDbClockAndDay,
  getGrowthRuntimeConfig,
  getPublishedLevelRules,
  grantXpEntry,
  type GrowthEventsConfig,
  type LevelRuleItem,
} from "@/modules/growth";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { rebuildRankingSnapshot } from "@/modules/rankings";
import { getDefaultSection, PgSiteRepository, SiteSettingsService } from "@/modules/site";
import { normalizePage, withPgTransaction, writeAdminAudit } from "./guard";

const RANKINGS_CONFIG_KEY = "rankings:boards";

// ==================== Growth Rules & Adjustment ====================

export interface AdminGrowthConfigDto {
  revision: string;
  levels: LevelRuleItem[];
  events: GrowthEventsConfig;
  repair: {
    monthlyQuota: number;
    lookbackDays: number;
  };
  history: Array<{
    revision: string;
    levelCount: number;
    createdAt: string;
  }>;
}

export async function getAdminGrowthConfig(params: {
  actor: AuthActor;
}): Promise<AdminGrowthConfigDto> {
  await assertAuthorized(params.actor, "site:settings");
  const pool = getAppPool();
  const [published, runtimeCfg, historyRes] = await Promise.all([
    getPublishedLevelRules(pool),
    getGrowthRuntimeConfig(),
    pool.query<{ revision: string; level_count: string; created_at: Date }>(
      `SELECT
         "revision"::text,
         COUNT(*)::text AS level_count,
         MIN("created_at") AS created_at
       FROM "level_rules"
       GROUP BY "revision"
       ORDER BY "revision" DESC
       LIMIT 20`,
    ),
  ]);

  return {
    revision: published.revision,
    levels: published.rules,
    events: runtimeCfg.events,
    repair: runtimeCfg.repair,
    history: historyRes.rows.map((r) => ({
      revision: r.revision,
      levelCount: Number(r.level_count),
      createdAt: r.created_at.toISOString(),
    })),
  };
}

export interface GrowthRulePreviewImpact {
  mode: "preview";
  affectedUsers: number;
  upgrades: number;
  downgrades: number;
  unchanged: number;
  levelDistribution: Array<{ level: number; name: string; count: number }>;
}

/**
 * 成长规则预览 / 发布 / 回退（PUT /api/admin/growth）：
 * - mode='preview'：只计算影响人数与等级分布，绝不修改线上 level_rules / growth_accounts / 已发布 settings（X015）
 * - mode='publish'：写入全新 revision 到 level_rules 并更新 settings.growth，写审计与 outbox
 * - mode='revert'：从历史 revision 复制并写入全新 revision（不覆写历史）
 */
export async function updateAdminGrowthRules(params: {
  actor: AuthActor;
  mode: "preview" | "publish" | "revert";
  fields:
    | {
        levels: LevelRuleItem[];
        events: GrowthEventsConfig;
        repair: { monthlyQuota: number; lookbackDays: number };
      }
    | { revision: number };
  reason: string;
  requestId: string;
}): Promise<
  | GrowthRulePreviewImpact
  | { id: string; version: number; revision: number; status: "published" }
> {
  await assertAuthorized(params.actor, "site:settings");
  const pool = getAppPool();

  if (params.mode === "preview") {
    if (!("levels" in params.fields)) {
      throw new AppError("VALIDATION_ERROR", { message: "预览模式必须提交完整 levels/events/repair" });
    }
    const candidateLevels = params.fields.levels;
    const accRes = await pool.query<{ xp: string; level: number }>(
      `SELECT "xp"::text, "level" FROM "growth_accounts"`,
    );

    let upgrades = 0;
    let downgrades = 0;
    let unchanged = 0;
    const dist = new Map<number, number>();
    for (const lvl of candidateLevels) {
      dist.set(lvl.level, 0);
    }

    for (const acc of accRes.rows) {
      const next = computeLevelProgress(Number(acc.xp), candidateLevels);
      dist.set(next.level, (dist.get(next.level) ?? 0) + 1);
      if (next.level > acc.level) upgrades += 1;
      else if (next.level < acc.level) downgrades += 1;
      else unchanged += 1;
    }

    return {
      mode: "preview",
      affectedUsers: upgrades + downgrades,
      upgrades,
      downgrades,
      unchanged,
      levelDistribution: candidateLevels.map((l) => ({
        level: l.level,
        name: l.name,
        count: dist.get(l.level) ?? 0,
      })),
    };
  }

  return withPgTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('openforum:growth_rules'))`);

    let targetLevels: LevelRuleItem[];
    let targetEvents: GrowthEventsConfig;
    let targetRepair: { monthlyQuota: number; lookbackDays: number };
    let revertedFromRevision: number | undefined;

    const currentSettings = await new SiteSettingsService(new PgSiteRepository(pool)).getEffectiveSection("growth");

    if (params.mode === "revert") {
      if (!("revision" in params.fields)) {
        throw new AppError("VALIDATION_ERROR", { message: "回退模式必须指定目标 revision" });
      }
      const targetRev = String(params.fields.revision);
      const revRows = await client.query<{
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
        [targetRev],
      );
      if (revRows.rows.length === 0) {
        throw new AppError("NOT_FOUND", { message: `等级规则修订 ${targetRev} 不存在` });
      }
      targetLevels = revRows.rows.map((r) => ({
        level: r.level,
        name: r.name,
        minXp: Number(r.min_xp),
        benefits: r.benefits as LevelRuleItem["benefits"],
        icon: r.icon as LevelRuleItem["icon"],
        color: r.color,
      }));
      targetEvents = currentSettings.values.events;
      targetRepair = currentSettings.values.repair;
      revertedFromRevision = params.fields.revision;
    } else {
      if (!("levels" in params.fields)) {
        throw new AppError("VALIDATION_ERROR", { message: "发布模式必须提交完整 levels/events/repair" });
      }
      targetLevels = params.fields.levels;
      targetEvents = params.fields.events;
      targetRepair = params.fields.repair;
    }

    const maxRevRes = await client.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "level_rules"`,
    );
    const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? "0") + 1;

    for (const lvl of targetLevels) {
      await client.query(
        `INSERT INTO "level_rules" ("revision", "level", "name", "min_xp", "benefits", "icon", "color")
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
        [
          String(nextRevision),
          lvl.level,
          lvl.name,
          String(lvl.minXp),
          JSON.stringify(lvl.benefits),
          lvl.icon ?? "Star",
          lvl.color ?? "#64748b",
        ],
      );
    }

    // 同步更新 settings.growth（保留 showLevel/joinRanking/rankRefreshMinutes）
    const sMaxRes = await client.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = 'growth'`,
    );
    const nextSettingsRev = Number(sMaxRes.rows[0]?.max_rev ?? "0") + 1;
    await client.query(
      `UPDATE "settings" SET "state" = 'archived', "updated_at" = now() WHERE "config_key" = 'growth' AND "state" = 'published'`,
    );
    const nextGrowthValue = {
      ...getDefaultSection("growth"),
      ...currentSettings.values,
      levels: targetLevels,
      events: targetEvents,
      repair: targetRepair,
    };
    await client.query(
      `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision", "version")
       VALUES ('growth', $1::jsonb, 'published', $2, $3, $3)`,
      [JSON.stringify(nextGrowthValue), params.actor.id, nextSettingsRev],
    );

    // 同事务按新阈值重算全部线上 growth_accounts.level 与 rules_revision（preview 模式下不会执行到此处）
    const accRes = await client.query<{ user_id: string; xp: string }>(
      `SELECT "user_id"::text, "xp"::text FROM "growth_accounts" ORDER BY "user_id" ASC FOR UPDATE`,
    );
    const levelBuckets = new Map<number, string[]>();
    let recalculatedUsers = 0;
    for (const acc of accRes.rows) {
      const computed = computeLevelProgress(Number(acc.xp), targetLevels);
      const list = levelBuckets.get(computed.level) ?? [];
      list.push(acc.user_id);
      levelBuckets.set(computed.level, list);
      recalculatedUsers += 1;
    }
    for (const [level, userIds] of levelBuckets.entries()) {
      await client.query(
        `UPDATE "growth_accounts"
         SET "level" = $1,
             "rules_revision" = $2,
             "version" = "version" + 1,
             "updated_at" = now()
         WHERE "user_id" = ANY($3::bigint[])`,
        [level, String(nextRevision), userIds],
      );
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: params.mode === "revert" ? "growth.rules.revert" : "growth.rules.publish",
      target: `level_rules:rev:${nextRevision}`,
      reason: params.reason,
      maskedDiff: {
        revision: nextRevision,
        levelCount: targetLevels.length,
        recalculatedUsers,
        ...(revertedFromRevision !== undefined ? { revertedFromRevision } : {}),
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'growth.rules.published', $2, $3, $4::jsonb, 'pending', now())
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `growth.rules.published:${nextRevision}`,
        String(nextRevision),
        nextRevision,
        JSON.stringify({ revision: nextRevision, mode: params.mode }),
      ],
    );

    return {
      id: String(nextRevision),
      version: nextRevision,
      revision: nextRevision,
      status: "published",
    };
  });
}

/**
 * 所有者手工调整 XP（POST /api/admin/growth/adjust）：
 * - 严格仅 owner + MFA + 近期二步
 * - |quantity| ∈ [1, 1000] 且必填存在的 caseId + 原因
 * - 扣减不得超过当前可用 XP
 */
export async function adjustUserGrowthXp(params: {
  actor: AuthActor;
  userId: string;
  quantity: number;
  caseId: string;
  reason: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  // 严格 owner + MFA + 近期二步
  await assertAuthorized(params.actor, "user:role_change");

  if (!Number.isInteger(params.quantity) || params.quantity === 0 || Math.abs(params.quantity) > 1000) {
    throw new AppError("VALIDATION_ERROR", { message: "调整数量必须为 [-1000, 1000] 内的非零整数" });
  }

  const runtimeCfg = await getGrowthRuntimeConfig();

  return withPgTransaction(async (client) => {
    const userRes = await client.query<{ id: string }>(`SELECT "id"::text FROM "users" WHERE "id" = $1`, [params.userId]);
    const caseRes = await client.query<{ id: string }>(`SELECT "id"::text FROM "cases" WHERE "id" = $1`, [params.caseId]);
    if (!userRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "目标用户不存在" });
    }
    if (!caseRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "关联案件不存在，人工调账必须关联有效案件" });
    }

    const { now, day } = await getDbClockAndDay(client, runtimeCfg.timezone);
    const result = await grantXpEntry(client, {
      userId: params.userId,
      sourceKey: `admin:adjust:${params.requestId}`,
      kind: "adjustment",
      rawXp: params.quantity,
      day,
      reason: params.reason,
      caseId: params.caseId,
      now,
    });

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "growth.xp.adjust",
      target: `user:${params.userId}`,
      reason: params.reason,
      maskedDiff: {
        entryId: result.entryId,
        caseId: params.caseId,
        delta: result.delta,
        previousXp: result.previousXp,
        newXp: result.newXp,
        previousLevel: result.previousLevel,
        newLevel: result.newLevel,
      },
      requestId: params.requestId,
      result: "ok",
    });

    return {
      id: result.entryId,
      version: 1,
      status: result.duplicate ? "already_applied" : "applied",
    };
  });
}

// ==================== Tasks Admin ====================

export interface AdminTaskItemDto {
  id: string;
  version: number;
  slug: string;
  revision: string;
  title: string;
  periodType: "once" | "day" | "lifetime";
  event: string;
  target: number;
  xp: number;
  badgeSlug: string | null;
  startsAt: string;
  endsAt: string | null;
  state: string;
  instanceCount: number;
  claimedCount: number;
}

export async function listAdminTasks(params: {
  actor: AuthActor;
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  items: AdminTaskItemDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const { page, pageSize, offset } = normalizePage(params.page, params.pageSize);
  const pool = getAppPool();

  const whereSql = params.status ? `WHERE td."state" = $1` : "";
  const values: unknown[] = params.status ? [params.status] : [];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM "task_definitions" td ${whereSql}`, values),
    pool.query<{
      id: string;
      version: string;
      slug: string;
      revision: string;
      title: string;
      period_type: "once" | "day" | "lifetime";
      event: string;
      target: number;
      xp: number;
      badge_slug: string | null;
      starts_at: Date;
      ends_at: Date | null;
      state: string;
      instance_count: string;
      claimed_count: string;
    }>(
      `SELECT
         td."id"::text,
         td."version"::text,
         td."slug",
         td."revision"::text,
         td."title",
         td."period_type",
         td."event",
         td."target",
         td."xp",
         b."slug" AS badge_slug,
         td."starts_at",
         td."ends_at",
         td."state",
         (SELECT COUNT(*)::text FROM "task_instances" ti WHERE ti."definition_id" = td."id") AS instance_count,
         (SELECT COUNT(*)::text FROM "task_instances" ti WHERE ti."definition_id" = td."id" AND ti."state" = 'claimed') AS claimed_count
       FROM "task_definitions" td
       LEFT JOIN "badges" b ON b."id" = td."badge_id"
       ${whereSql}
       ORDER BY td."slug" ASC, td."revision" DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize + 1, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? "0");
  const hasMore = rowsRes.rows.length > pageSize;
  const items: AdminTaskItemDto[] = rowsRes.rows.slice(0, pageSize).map((r) => ({
    id: r.id,
    version: Number(r.version),
    slug: r.slug,
    revision: r.revision,
    title: r.title,
    periodType: r.period_type,
    event: r.event,
    target: r.target,
    xp: r.xp,
    badgeSlug: r.badge_slug,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at ? r.ends_at.toISOString() : null,
    state: r.state,
    instanceCount: Number(r.instance_count),
    claimedCount: Number(r.claimed_count),
  }));

  return { items, page, pageSize, hasMore, total };
}

export async function createAdminTask(params: {
  actor: AuthActor;
  fields: {
    slug: string;
    title: string;
    type: "once" | "day" | "lifetime";
    event: string;
    target: number;
    xp: number;
    badgeSlug?: string | null;
    startsAt?: string;
    endsAt?: string | null;
    enabled: boolean;
  };
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    let badgeId: string | null = null;
    if (params.fields.badgeSlug) {
      const bRes = await client.query<{ id: string; system: boolean }>(
        `SELECT "id"::text, "system" FROM "badges" WHERE "slug" = $1`,
        [params.fields.badgeSlug],
      );
      if (!bRes.rows[0]) {
        throw new AppError("NOT_FOUND", { message: `徽章 ${params.fields.badgeSlug} 不存在` });
      }
      if (bRes.rows[0].system) {
        throw new AppError("FORBIDDEN", { message: "任务奖励禁止绑定系统角色徽章" });
      }
      badgeId = bRes.rows[0].id;
    }

    const revRes = await client.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "task_definitions" WHERE "slug" = $1`,
      [params.fields.slug],
    );
    const nextRev = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
    const state = params.fields.enabled ? "published" : "draft";

    if (state === "published") {
      await client.query(
        `UPDATE "task_definitions" SET "state" = 'disabled', "updated_at" = now()
         WHERE "slug" = $1 AND "state" = 'published'`,
        [params.fields.slug],
      );
    }

    const startsAt = params.fields.startsAt ? new Date(params.fields.startsAt) : new Date();
    const endsAt = params.fields.endsAt ? new Date(params.fields.endsAt) : null;
    if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
      throw new AppError("VALIDATION_ERROR", { message: "任务结束时间必须晚于开始时间" });
    }

    const ins = await client.query<{ id: string; version: string; state: string }>(
      `INSERT INTO "task_definitions"
         ("slug", "revision", "title", "period_type", "event", "target", "xp", "badge_id", "starts_at", "ends_at", "state")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING "id"::text, "version"::text, "state"`,
      [
        params.fields.slug,
        String(nextRev),
        params.fields.title,
        params.fields.type,
        params.fields.event,
        params.fields.target,
        params.fields.xp,
        badgeId,
        startsAt,
        endsAt,
        state,
      ],
    );
    const row = ins.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "task.create",
      target: `task_def:${row.id}`,
      maskedDiff: { slug: params.fields.slug, revision: nextRev, state, xp: params.fields.xp },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: row.id, version: Number(row.version), status: row.state };
  });
}

export async function updateAdminTask(params: {
  actor: AuthActor;
  id: string;
  fields: Partial<{
    slug: string;
    title: string;
    type: "once" | "day" | "lifetime";
    event: string;
    target: number;
    xp: number;
    badgeSlug: string | null;
    startsAt: string;
    endsAt: string | null;
    enabled: boolean;
  }>;
  reason: string;
  requestId: string;
}): Promise<{ id: string; version: number; status: string }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      slug: string;
      title: string;
      period_type: string;
      event: string;
      target: number;
      xp: number;
      badge_id: string | null;
      starts_at: Date;
      ends_at: Date | null;
      state: string;
      version: string;
    }>(
      `SELECT "id"::text, "slug", "title", "period_type", "event", "target", "xp", "badge_id"::text, "starts_at", "ends_at", "state", "version"::text
       FROM "task_definitions"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("NOT_FOUND", { message: "任务定义不存在" });
    }

    let badgeId = existing.badge_id;
    if (params.fields.badgeSlug !== undefined) {
      if (params.fields.badgeSlug === null) {
        badgeId = null;
      } else {
        const bRes = await client.query<{ id: string; system: boolean }>(
          `SELECT "id"::text, "system" FROM "badges" WHERE "slug" = $1`,
          [params.fields.badgeSlug],
        );
        if (!bRes.rows[0]) {
          throw new AppError("NOT_FOUND", { message: `徽章 ${params.fields.badgeSlug} 不存在` });
        }
        if (bRes.rows[0].system) {
          throw new AppError("FORBIDDEN", { message: "任务奖励禁止绑定系统角色徽章" });
        }
        badgeId = bRes.rows[0].id;
      }
    }

    const nextSlug = params.fields.slug ?? existing.slug;
    const nextState =
      params.fields.enabled !== undefined
        ? params.fields.enabled
          ? "published"
          : "disabled"
        : existing.state;

    if (nextState === "published") {
      await client.query(
        `UPDATE "task_definitions" SET "state" = 'disabled', "updated_at" = now()
         WHERE "slug" = $1 AND "state" = 'published' AND "id" <> $2`,
        [nextSlug, existing.id],
      );
    }

    const startsAt = params.fields.startsAt ? new Date(params.fields.startsAt) : existing.starts_at;
    const endsAt = params.fields.endsAt !== undefined
      ? params.fields.endsAt
        ? new Date(params.fields.endsAt)
        : null
      : existing.ends_at;
    if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
      throw new AppError("VALIDATION_ERROR", { message: "任务结束时间必须晚于开始时间" });
    }

    const upd = await client.query<{ version: string; state: string }>(
      `UPDATE "task_definitions"
       SET "slug" = $2,
           "title" = $3,
           "period_type" = $4,
           "event" = $5,
           "target" = $6,
           "xp" = $7,
           "badge_id" = $8,
           "starts_at" = $9,
           "ends_at" = $10,
           "state" = $11,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1
       RETURNING "version"::text, "state"`,
      [
        existing.id,
        nextSlug,
        params.fields.title ?? existing.title,
        params.fields.type ?? existing.period_type,
        params.fields.event ?? existing.event,
        params.fields.target ?? existing.target,
        params.fields.xp ?? existing.xp,
        badgeId,
        startsAt,
        endsAt,
        nextState,
      ],
    );
    const row = upd.rows[0]!;

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "task.update",
      target: `task_def:${existing.id}`,
      reason: params.reason,
      maskedDiff: {
        before: { state: existing.state, xp: existing.xp },
        after: { state: row.state, xp: params.fields.xp ?? existing.xp },
      },
      requestId: params.requestId,
      result: "ok",
    });

    return { id: existing.id, version: Number(row.version), status: row.state };
  });
}

// ==================== Rankings Admin ====================

const ALL_BOARDS: readonly RankingBoard[] = ["level", "checkin", "contribution", "activity"];

async function readRankingBoardsState(): Promise<Record<RankingBoard, boolean>> {
  const pool = getAppPool();
  const res = await pool.query<{ value: unknown }>(
    `SELECT "value" FROM "settings" WHERE "config_key" = $1 AND "state" = 'published' ORDER BY "revision" DESC LIMIT 1`,
    [RANKINGS_CONFIG_KEY],
  );
  const raw = (res.rows[0]?.value ?? {}) as Record<string, unknown>;
  return {
    level: raw.level !== false,
    checkin: raw.checkin !== false,
    contribution: raw.contribution !== false,
    activity: raw.activity !== false,
  };
}

export async function getAdminRankingsStatus(params: {
  actor: AuthActor;
}): Promise<{
  featureEnabled: boolean;
  boards: Array<{
    board: RankingBoard;
    enabled: boolean;
    rowCount: number;
    lastUpdatedAt: string | null;
  }>;
  excludedCounts: {
    hiddenLevelUsers: number;
    optedOutUsers: number;
    inactiveUsers: number;
  };
}> {
  await assertAuthorized(params.actor, "site:settings");
  const pool = getAppPool();
  const [cfg, enabledMap, statsRes, exclRes] = await Promise.all([
    getGrowthRuntimeConfig(),
    readRankingBoardsState(),
    pool.query<{ board: RankingBoard; row_count: string; updated_at: Date | null }>(
      `SELECT "board", COUNT(*)::text AS row_count, MAX("updated_at") AS updated_at
       FROM "rank_rows"
       GROUP BY "board"`,
    ),
    pool.query<{ hidden_cnt: string; opt_out_cnt: string; inactive_cnt: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE ga."show_level" = false)::text AS hidden_cnt,
         COUNT(*) FILTER (WHERE ga."join_ranking" = false)::text AS opt_out_cnt,
         COUNT(*) FILTER (WHERE u."status" <> 'active' OR u."deleted_at" IS NOT NULL)::text AS inactive_cnt
       FROM "growth_accounts" ga
       INNER JOIN "users" u ON u."id" = ga."user_id"`,
    ),
  ]);

  const statsMap = new Map(statsRes.rows.map((r) => [r.board, r]));
  const excl = exclRes.rows[0];

  return {
    featureEnabled: cfg.features.rankings,
    boards: ALL_BOARDS.map((board) => {
      const s = statsMap.get(board);
      return {
        board,
        enabled: enabledMap[board],
        rowCount: Number(s?.row_count ?? "0"),
        lastUpdatedAt: s?.updated_at ? s.updated_at.toISOString() : null,
      };
    }),
    excludedCounts: {
      hiddenLevelUsers: Number(excl?.hidden_cnt ?? "0"),
      optedOutUsers: Number(excl?.opt_out_cnt ?? "0"),
      inactiveUsers: Number(excl?.inactive_cnt ?? "0"),
    },
  };
}

export async function toggleAdminRankingBoard(params: {
  actor: AuthActor;
  board: RankingBoard;
  enabled: boolean;
  reason: string;
  requestId: string;
}): Promise<{ ok: true }> {
  await assertAuthorized(params.actor, "site:settings");

  return withPgTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`openforum:${RANKINGS_CONFIG_KEY}`]);
    const current = await readRankingBoardsState();
    const next = { ...current, [params.board]: params.enabled };

    const revRes = await client.query<{ max_rev: string | null }>(
      `SELECT MAX("revision")::text AS max_rev FROM "settings" WHERE "config_key" = $1`,
      [RANKINGS_CONFIG_KEY],
    );
    const nextRev = Number(revRes.rows[0]?.max_rev ?? "0") + 1;
    await client.query(
      `UPDATE "settings" SET "state" = 'archived', "updated_at" = now() WHERE "config_key" = $1 AND "state" = 'published'`,
      [RANKINGS_CONFIG_KEY],
    );
    await client.query(
      `INSERT INTO "settings" ("config_key", "value", "state", "editor_id", "revision", "version")
       VALUES ($1, $2::jsonb, 'published', $3, $4, $4)`,
      [RANKINGS_CONFIG_KEY, JSON.stringify(next), params.actor.id, nextRev],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "rankings.board.toggle",
      target: `rankings:${params.board}`,
      reason: params.reason,
      maskedDiff: { before: current[params.board], after: params.enabled },
      requestId: params.requestId,
      result: "ok",
    });

    return { ok: true };
  });
}

export async function rebuildAdminRanking(params: {
  actor: AuthActor;
  board: RankingBoard;
  period: RankingPeriod;
  reason: string;
  requestId: string;
}): Promise<{
  id: string;
  status: "succeeded";
  kind: string;
  reason: string;
}> {
  await assertAuthorized(params.actor, "site:settings");
  const rebuilt = await rebuildRankingSnapshot(params.board, params.period);

  await writeAdminAudit(getAppPool(), {
    actorId: params.actor.id,
    action: "rankings.rebuild",
    target: `rankings:${params.board}:${params.period}`,
    reason: params.reason,
    maskedDiff: {
      startDay: rebuilt.startDay,
      revision: rebuilt.revision,
      rowCount: rebuilt.rowCount,
    },
    requestId: params.requestId,
    result: "ok",
  });

  return {
    id: rebuilt.revision,
    status: "succeeded",
    kind: `ranking_rebuild_${params.board}_${params.period}`,
    reason: `已重算 ${rebuilt.rowCount} 条排名记录`,
  };
}
