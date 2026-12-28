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
  communityOps: {
    todayCheckins: number;
    validEntriesCount: number;
    unfulfilledAwardsCount: number;
    falsePositiveAppealsCount: number;
  } | null;
  metrics: OverviewMetricCard[];
}

/**
 * 后台仪表盘（GET /api/admin/overview）：
 * - 版主仅看其有效辖区分类数据（category_id IN (...)）
 * - 管理员/所有者看全站统计 + 退信/任务积压/备份年龄 + 社区运营指标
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

    const latestBackup = backupRes.rows[0];
    const backupAgeMinutes = latestBackup?.finished_at
      ? Math.max(0, Math.floor((now.getTime() - latestBackup.finished_at.getTime()) / 60_000))
      : null;

    adminOps = {
      bouncedMailCount: Number(mailBouncedRes.rows[0]?.cnt ?? "0"),
      deadJobCount: Number(jobsRes.rows[0]?.dead_cnt ?? "0"),
      retryJobCount: Number(jobsRes.rows[0]?.retry_cnt ?? "0"),
      backupAgeMinutes,
      lastBackupRef: latestBackup?.backup_ref ?? null,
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
    communityOps,
    metrics,
  };
}
