import fs from "node:fs";
import { getAppPool } from "@/db/client";
import { formatDayInTimeZone, getGrowthRuntimeConfig } from "@/modules/growth";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import { getActiveModeratorCategoryIds } from "./guard";

export interface OverviewMetricCard {
  key: string;
  label: string;
  value: number | string | null;
  href: string;
}

export interface AdminBackupHealthDto {
  source: "status_file" | "releases_fallback";
  lastStatus: "ok" | "failed" | "unknown";
  backupAgeMinutes: number | null;
  scheduledIntervalMinutes: number | null;
  guaranteedRpoMinutes: number | null;
  rpoGuaranteeStatus: "meets_target" | "exceeds_target_without_wal" | "unscheduled" | "unknown";
  diskUsedPercent: number | null;
  remoteOffsiteStatus: "synced" | "failed" | "pending_unconfigured" | "unknown";
  alertLevel: "ok" | "info" | "warning" | "critical";
  lastBackupId: string | null;
  lastSuccessAt: string | null;
  rpoExplanation: string;
}

export interface AdminOverviewDto {
  scope: "global" | "moderator";
  categoryIds: string[];
  timezone: string;
  todayDay: string;
  todayNewTopics: number;
  todayNewComments: number;
  pendingModerationCount: number;
  oldestPendingAt: string | null;
  openReportsCount: number;
  activeUsers7d: number;
  adminOps: {
    bouncedMailCount: number;
    deadJobCount: number;
    retryJobCount: number;
    backupAgeMinutes: number | null;
    lastBackupRef: string | null;
  } | null;
  backupHealth: AdminBackupHealthDto | null;
  communityOps: {
    todayCheckins: number;
    validEntriesCount: number;
    unfulfilledAwardsCount: number;
    falsePositiveAppealsCount: number;
  } | null;
  metrics: OverviewMetricCard[];
}

const DEFAULT_STALE_BASE_SECONDS = 24 * 60 * 60;
const STALE_MULTIPLIER = 1.5;

/**
 * 只读解析 BACKUP_STATUS_FILE 指向的备份健康状态 JSON。
 * 任何文件缺失、权限或格式异常均返回 null，绝不抛错阻断管理概览。
 */
export function readBackupHealthFromStatusFile(params: {
  statusFilePath?: string;
  now: Date;
}): AdminBackupHealthDto | null {
  const filePath = params.statusFilePath?.trim();
  if (!filePath) return null;

  let raw: Record<string, unknown>;
  try {
    const content = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const lastStatus: AdminBackupHealthDto["lastStatus"] =
    raw.lastStatus === "ok" || raw.lastStatus === "failed" ? raw.lastStatus : "unknown";

  const lastBackupId = typeof raw.lastBackupId === "string" && raw.lastBackupId.trim()
    ? raw.lastBackupId.trim()
    : null;

  const lastSuccessAt = typeof raw.lastSuccessAt === "string" && raw.lastSuccessAt.trim()
    ? raw.lastSuccessAt.trim()
    : typeof raw.backupCreatedAt === "string" && raw.backupCreatedAt.trim()
      ? raw.backupCreatedAt.trim()
      : null;

  const parsedSuccessMs = lastSuccessAt ? Date.parse(lastSuccessAt) : Number.NaN;
  const hasValidSuccessTime = Number.isFinite(parsedSuccessMs);
  const backupAgeMinutes = hasValidSuccessTime
    ? Math.max(0, Math.floor((params.now.getTime() - parsedSuccessMs) / 60_000))
    : null;
  const backupAgeSeconds = hasValidSuccessTime
    ? Math.max(0, Math.round((params.now.getTime() - parsedSuccessMs) / 1000))
    : null;

  const scheduledIntervalSeconds =
    typeof raw.scheduledIntervalSeconds === "number" &&
    Number.isFinite(raw.scheduledIntervalSeconds) &&
    raw.scheduledIntervalSeconds > 0
      ? Math.round(raw.scheduledIntervalSeconds)
      : null;
  const scheduledIntervalMinutes =
    scheduledIntervalSeconds !== null ? Math.round(scheduledIntervalSeconds / 60) : null;

  const guaranteedRpoSeconds =
    typeof raw.guaranteedRpoSeconds === "number" &&
    Number.isFinite(raw.guaranteedRpoSeconds) &&
    raw.guaranteedRpoSeconds > 0
      ? Math.round(raw.guaranteedRpoSeconds)
      : null;
  const guaranteedRpoMinutes =
    guaranteedRpoSeconds !== null ? Math.round(guaranteedRpoSeconds / 60) : null;

  const rpoGuaranteeStatus: AdminBackupHealthDto["rpoGuaranteeStatus"] =
    raw.rpoGuaranteeStatus === "meets_target" ||
    raw.rpoGuaranteeStatus === "exceeds_target_without_wal" ||
    raw.rpoGuaranteeStatus === "unscheduled"
      ? raw.rpoGuaranteeStatus
      : "unknown";

  const diskUsedPercent =
    typeof raw.diskUsedPercent === "number" && Number.isFinite(raw.diskUsedPercent)
      ? Math.min(100, Math.max(0, Math.round(raw.diskUsedPercent * 10) / 10))
      : null;

  const remoteObj =
    raw.remoteOffsite && typeof raw.remoteOffsite === "object" && !Array.isArray(raw.remoteOffsite)
      ? (raw.remoteOffsite as Record<string, unknown>)
      : null;
  const remoteOffsiteStatus: AdminBackupHealthDto["remoteOffsiteStatus"] =
    remoteObj?.status === "synced" ||
    remoteObj?.status === "failed" ||
    remoteObj?.status === "pending_unconfigured"
      ? remoteObj.status
      : "unknown";

  const staleThresholdSeconds = Math.round(
    (scheduledIntervalSeconds ?? DEFAULT_STALE_BASE_SECONDS) * STALE_MULTIPLIER,
  );
  const isStale = backupAgeSeconds !== null && backupAgeSeconds > staleThresholdSeconds;

  let alertLevel: AdminBackupHealthDto["alertLevel"] = "ok";
  if (
    lastStatus === "failed" ||
    !hasValidSuccessTime ||
    isStale ||
    (diskUsedPercent !== null && diskUsedPercent >= 90)
  ) {
    alertLevel = "critical";
  } else if (
    (diskUsedPercent !== null && diskUsedPercent >= 80) ||
    remoteOffsiteStatus === "failed"
  ) {
    alertLevel = "warning";
  } else if (
    remoteOffsiteStatus === "pending_unconfigured" ||
    rpoGuaranteeStatus === "exceeds_target_without_wal" ||
    rpoGuaranteeStatus === "unscheduled"
  ) {
    alertLevel = "info";
  }

  const rpoExplanation =
    typeof raw.rpoExplanation === "string" && raw.rpoExplanation.trim()
      ? raw.rpoExplanation.trim()
      : "备份样本年龄仅代表最近一次快照新鲜度，不等同于持续可保证 RPO。";

  return {
    source: "status_file",
    lastStatus,
    backupAgeMinutes,
    scheduledIntervalMinutes,
    guaranteedRpoMinutes,
    rpoGuaranteeStatus,
    diskUsedPercent,
    remoteOffsiteStatus,
    alertLevel,
    lastBackupId,
    lastSuccessAt: hasValidSuccessTime ? lastSuccessAt : null,
    rpoExplanation,
  };
}

/**
 * 后台仪表盘（GET /api/admin/overview）：
 * - 版主仅看其有效辖区分类数据（category_id IN (...)）
 * - 管理员/所有者看全站统计 + 退信/任务积压/备份健康 + 社区运营指标
 * - 所有数值下钻到对应队列筛选 URL
 */
export async function getAdminOverview(params: {
  actor: AuthActor;
  now?: Date;
}): Promise<AdminOverviewDto> {
  const decision = await assertAuthorized(params.actor, "mod:access", {}, { now: params.now });
  const isGlobal = decision.identity === "admin" || decision.identity === "owner";

  const pool = getAppPool();
  const now = params.now ?? new Date();
  const growthCfg = await getGrowthRuntimeConfig();
  const todayDay = formatDayInTimeZone(now, growthCfg.timezone);

  const categoryIds = isGlobal
    ? []
    : await getActiveModeratorCategoryIds(params.actor.id!, pool, now);

  // 如果版主无有效辖区（理论上 mod:access 已拦，此处纵深防御）
  const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const catFilterSql = isGlobal ? "" : `AND "category_id" = ANY($2::bigint[])`;
  const topicArgs: unknown[] = isGlobal ? [since24h] : [since24h, categoryIds];
  const caseArgs: unknown[] = isGlobal ? [] : [categoryIds];
  const caseCatWhere = isGlobal ? "" : `AND "category_id" = ANY($1::bigint[])`;

  const [
    todayTopicsRes,
    todayCommentsRes,
    pendingRes,
    openReportsRes,
    activeUsersRes,
  ] = await Promise.all([
    pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM "topics"
       WHERE "created_at" >= $1 AND "status" <> 'draft' ${catFilterSql}`,
      topicArgs,
    ),
    isGlobal
      ? pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM "comments" WHERE "created_at" >= $1`,
          [since24h],
        )
      : pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM "comments" c
           INNER JOIN "topics" t ON t."id" = c."topic_id"
           WHERE c."created_at" >= $1 AND t."category_id" = ANY($2::bigint[])`,
          [since24h, categoryIds],
        ),
    pool.query<{ cnt: string; oldest: Date | null }>(
      `SELECT COUNT(*)::text AS cnt, MIN("created_at") AS oldest
       FROM "cases"
       WHERE "status" IN ('open', 'claimed') ${caseCatWhere}`,
      caseArgs,
    ),
    isGlobal
      ? pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM "reports" r
           INNER JOIN "cases" c ON c."id" = r."case_id"
           WHERE c."status" IN ('open', 'claimed')`,
        )
      : pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM "reports" r
           INNER JOIN "cases" c ON c."id" = r."case_id"
           WHERE c."status" IN ('open', 'claimed')
             AND c."category_id" = ANY($1::bigint[])`,
          [categoryIds],
        ),
    isGlobal
      ? pool.query<{ cnt: string }>(
          `SELECT COUNT(DISTINCT "author_id")::text AS cnt
           FROM (
             SELECT "author_id" FROM "topics" WHERE "created_at" >= $1
             UNION
             SELECT "author_id" FROM "comments" WHERE "created_at" >= $1
           ) active_authors`,
          [since7d],
        )
      : pool.query<{ cnt: string }>(
          `SELECT COUNT(DISTINCT "author_id")::text AS cnt
           FROM (
             SELECT "author_id" FROM "topics"
             WHERE "created_at" >= $1 AND "category_id" = ANY($2::bigint[])
             UNION
             SELECT c."author_id" FROM "comments" c
             INNER JOIN "topics" t ON t."id" = c."topic_id"
             WHERE c."created_at" >= $1 AND t."category_id" = ANY($2::bigint[])
           ) active_authors`,
          [since7d, categoryIds],
        ),
  ]);

  const todayNewTopics = Number(todayTopicsRes.rows[0]?.cnt ?? "0");
  const todayNewComments = Number(todayCommentsRes.rows[0]?.cnt ?? "0");
  const pendingModerationCount = Number(pendingRes.rows[0]?.cnt ?? "0");
  const oldestPendingAt = pendingRes.rows[0]?.oldest
    ? pendingRes.rows[0].oldest.toISOString()
    : null;
  const openReportsCount = Number(openReportsRes.rows[0]?.cnt ?? "0");
  const activeUsers7d = Number(activeUsersRes.rows[0]?.cnt ?? "0");

  let adminOps: AdminOverviewDto["adminOps"] = null;
  let backupHealth: AdminOverviewDto["backupHealth"] = null;
  let communityOps: AdminOverviewDto["communityOps"] = null;

  if (isGlobal) {
    const [
      mailBouncedRes,
      jobsRes,
      backupRes,
      checkinsRes,
      entriesRes,
      awardsRes,
      fpAppealsRes,
    ] = await Promise.all([
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "mail_jobs" WHERE "status" IN ('failed', 'suppressed', 'unknown')`,
      ),
      pool.query<{ dead_cnt: string; retry_cnt: string }>(
        `SELECT
           COUNT(*) FILTER (WHERE "state" = 'dead')::text AS dead_cnt,
           COUNT(*) FILTER (WHERE "state" = 'retry')::text AS retry_cnt
         FROM "outbox"`,
      ),
      pool.query<{ backup_ref: string | null; finished_at: Date | null }>(
        `SELECT "backup_ref", "finished_at"
         FROM "releases"
         WHERE "backup_ref" IS NOT NULL
         ORDER BY COALESCE("finished_at", "created_at") DESC
         LIMIT 1`,
      ),
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "checkins" WHERE "day" = $1::date AND "kind" = 'actual'`,
        [todayDay],
      ),
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "giveaway_entries" WHERE "state" = 'entered'`,
      ),
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM "awards" WHERE "status" IN ('offered', 'claimed')`,
      ),
      pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM "appeals" a
         WHERE a."status" IN ('submitted', 'reviewing')`,
      ),
    ]);

    const statusFileHealth = readBackupHealthFromStatusFile({
      statusFilePath: process.env.BACKUP_STATUS_FILE,
      now,
    });

    if (statusFileHealth) {
      backupHealth = statusFileHealth;
    } else {
      const latestBackup = backupRes.rows[0];
      const fallbackAgeMinutes = latestBackup?.finished_at
        ? Math.max(0, Math.floor((now.getTime() - latestBackup.finished_at.getTime()) / 60_000))
        : null;
      backupHealth = {
        source: "releases_fallback",
        lastStatus: "unknown",
        backupAgeMinutes: fallbackAgeMinutes,
        scheduledIntervalMinutes: null,
        guaranteedRpoMinutes: null,
        rpoGuaranteeStatus: "unscheduled",
        diskUsedPercent: null,
        remoteOffsiteStatus: "unknown",
        alertLevel:
          fallbackAgeMinutes !== null && fallbackAgeMinutes > 24 * 60 * 1.5
            ? "critical"
            : "info",
        lastBackupId: latestBackup?.backup_ref ?? null,
        lastSuccessAt: latestBackup?.finished_at
          ? latestBackup.finished_at.toISOString()
          : null,
        rpoExplanation:
          "未接入定时备份状态文件（BACKUP_STATUS_FILE），以下仅回退展示 releases 表记录的快照时间，不可作为持续 RPO 达标证据。",
      };
    }

    adminOps = {
      bouncedMailCount: Number(mailBouncedRes.rows[0]?.cnt ?? "0"),
      deadJobCount: Number(jobsRes.rows[0]?.dead_cnt ?? "0"),
      retryJobCount: Number(jobsRes.rows[0]?.retry_cnt ?? "0"),
      backupAgeMinutes: backupHealth.backupAgeMinutes,
      lastBackupRef: backupHealth.lastBackupId,
    };

    communityOps = {
      todayCheckins: Number(checkinsRes.rows[0]?.cnt ?? "0"),
      validEntriesCount: Number(entriesRes.rows[0]?.cnt ?? "0"),
      unfulfilledAwardsCount: Number(awardsRes.rows[0]?.cnt ?? "0"),
      falsePositiveAppealsCount: Number(fpAppealsRes.rows[0]?.cnt ?? "0"),
    };
  }

  const metrics: OverviewMetricCard[] = [
    { key: "todayTopics", label: "今日新增主题", value: todayNewTopics, href: "/admin/moderation?status=pending_review" },
    { key: "pendingModeration", label: "待审案件", value: pendingModerationCount, href: "/admin/moderation?status=pending_review" },
    { key: "oldestPending", label: "待审最久", value: oldestPendingAt, href: "/admin/moderation?status=pending_review" },
    { key: "openReports", label: "未决举报", value: openReportsCount, href: "/admin/moderation?status=reported" },
    { key: "activeUsers7d", label: "近 7 日活跃", value: activeUsers7d, href: isGlobal ? "/admin/users" : "/admin/moderation" },
  ];

  if (isGlobal && adminOps && communityOps) {
    metrics.push(
      { key: "bouncedMail", label: "异常/退信邮件", value: adminOps.bouncedMailCount, href: "/admin/mail?status=failed" },
      { key: "deadJobs", label: "死信任务", value: adminOps.deadJobCount, href: "/admin/jobs?status=dead" },
      { key: "todayCheckins", label: "今日实签人数", value: communityOps.todayCheckins, href: "/admin/growth" },
      { key: "validEntries", label: "有效参与人数", value: communityOps.validEntriesCount, href: "/admin/giveaways" },
      { key: "unfulfilledAwards", label: "未履约奖品", value: communityOps.unfulfilledAwardsCount, href: "/admin/giveaways?state=fulfilling" },
      { key: "falsePositiveAppeals", label: "待复核申诉", value: communityOps.falsePositiveAppealsCount, href: "/admin/appeals?status=submitted" },
    );
  }

  return {
    scope: isGlobal ? "global" : "moderator",
    categoryIds,
    timezone: growthCfg.timezone,
    todayDay,
    todayNewTopics,
    todayNewComments,
    pendingModerationCount,
    oldestPendingAt,
    openReportsCount,
    activeUsers7d,
    adminOps,
    backupHealth,
    communityOps,
    metrics,
  };
}
