import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { RankingBoard, RankingPeriod } from "@/contracts/growth";
import {
  assignCompetitionRanks,
  formatDayInTimeZone,
  getDbClockAndDay,
  getGrowthRuntimeConfig,
  monthStartDay,
  startOfDayInTimeZone,
  weekStartMonday,
} from "@/modules/growth";

export const RANKING_PAGE_SIZE = 25;
export const RANKING_MAX_ENTRIES = 100;

export function startDayForPeriod(period: RankingPeriod, todayDay: string): string {
  if (period === "week") return weekStartMonday(todayDay);
  if (period === "month") return monthStartDay(todayDay);
  return "1970-01-01";
}

function validateBoardAndPeriod(board: RankingBoard, period: RankingPeriod): void {
  if (board === "level" && period !== "all") {
    throw new AppError("VALIDATION_ERROR", {
      message: "等级榜仅支持全部时间 (all)",
      details: { board, period },
    });
  }
}

export interface PublicRankingRowDto {
  rank: number;
  score: number;
  displayName: string;
  avatarUrl: string | null;
  profileUrl: string;
  level: number;
}

export interface PublicRankingsPageDto {
  board: RankingBoard;
  period: RankingPeriod;
  startDay: string;
  timezone: string;
  updatedAt: string | null;
  refreshMinutes: number;
  items: PublicRankingRowDto[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

/**
 * 15 分钟榜单快照重建作业（原子切换 revision）：
 * - level：按 GREATEST(0, xp)，仅支持 all
 * - checkin：仅统计周期内 kind='actual' 的实签天数（补签绝不计入）
 * - contribution：周期内自然贡献净 XP（topic/like/accepted 及其对应 reversal 归原周期）
 * - activity：周期内含实签或有效主题/回复的不同站点自然日数
 * - 同分同名次（1, 1, 3），次序按 reached_at ASC, user_id ASC
 */
export async function rebuildRankingSnapshot(
  board: RankingBoard,
  period: RankingPeriod,
  options: { overrideNow?: Date } = {},
): Promise<{ board: RankingBoard; period: RankingPeriod; startDay: string; revision: string; rowCount: number }> {
  validateBoardAndPeriod(board, period);

  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  const dbClock = await getDbClockAndDay(pool, cfg.timezone);
  const now = options.overrideNow ?? dbClock.now;
  const todayDay = formatDayInTimeZone(now, cfg.timezone);
  const startDay = startDayForPeriod(period, todayDay);
  const startUtc = startOfDayInTimeZone(startDay, cfg.timezone);

  let rawRows: Array<{ userId: string; score: number; reachedAt: Date }> = [];

  if (board === "level") {
    const res = await pool.query<{ user_id: string; score: string; reached_at: Date }>(
      `SELECT
         ga."user_id"::text,
         GREATEST(0, ga."xp")::text AS score,
         COALESCE(
           (
             SELECT MAX(xe."created_at")
             FROM "xp_entries" xe
             WHERE xe."user_id" = ga."user_id"
           ),
           ga."created_at"
         ) AS reached_at
       FROM "growth_accounts" ga
       INNER JOIN "users" u ON u."id" = ga."user_id"
       WHERE ga."join_ranking" = true
         AND ga."show_level" = true
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
         AND GREATEST(0, ga."xp") > 0`,
    );
    rawRows = res.rows.map((r) => ({
      userId: r.user_id,
      score: Number(r.score),
      reachedAt: r.reached_at,
    }));
  } else if (board === "checkin") {
    const res = await pool.query<{ user_id: string; score: string; reached_at: Date }>(
      `SELECT
         c."user_id"::text,
         COUNT(*)::text AS score,
         MAX(c."created_at") AS reached_at
       FROM "checkins" c
       INNER JOIN "growth_accounts" ga ON ga."user_id" = c."user_id"
       INNER JOIN "users" u ON u."id" = c."user_id"
       WHERE c."kind" = 'actual'
         AND c."day" >= $1::date
         AND c."day" <= $2::date
         AND ga."join_ranking" = true
         AND ga."show_level" = true
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
       GROUP BY c."user_id"
       HAVING COUNT(*) > 0`,
      [startDay, todayDay],
    );
    rawRows = res.rows.map((r) => ({
      userId: r.user_id,
      score: Number(r.score),
      reachedAt: r.reached_at,
    }));
  } else if (board === "contribution") {
    // 自然贡献净值：包含 topic/like/accepted 原行以及指向这些原行的 reversal 行（归原行 day）
    const res = await pool.query<{ user_id: string; score: string; reached_at: Date }>(
      `SELECT
         xe."user_id"::text,
         SUM(xe."delta")::text AS score,
         MAX(xe."created_at") AS reached_at
       FROM "xp_entries" xe
       LEFT JOIN "xp_entries" orig ON orig."id" = xe."previous_id"
       INNER JOIN "growth_accounts" ga ON ga."user_id" = xe."user_id"
       INNER JOIN "users" u ON u."id" = xe."user_id"
       WHERE (
         xe."kind" IN ('topic', 'like', 'accepted')
         OR (xe."kind" = 'reversal' AND orig."kind" IN ('topic', 'like', 'accepted'))
       )
         AND xe."day" >= $1::date
         AND xe."day" <= $2::date
         AND ga."join_ranking" = true
         AND ga."show_level" = true
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
       GROUP BY xe."user_id"
       HAVING SUM(xe."delta") > 0`,
      [startDay, todayDay],
    );
    rawRows = res.rows.map((r) => ({
      userId: r.user_id,
      score: Number(r.score),
      reachedAt: r.reached_at,
    }));
  } else {
    // activity：含实签或至少一次有效主题/回复的不同站点自然日期数
    const res = await pool.query<{ user_id: string; score: string; reached_at: Date }>(
      `WITH active_events AS (
         SELECT
           c."user_id",
           c."day"::text AS active_day,
           c."created_at" AS event_at
         FROM "checkins" c
         WHERE c."kind" = 'actual'
           AND c."day" >= $1::date
           AND c."day" <= $2::date
         UNION ALL
         SELECT
           t."author_id" AS user_id,
           to_char(t."published_at" AT TIME ZONE $3, 'YYYY-MM-DD') AS active_day,
           t."published_at" AS event_at
         FROM "topics" t
         WHERE t."status" = 'published'
           AND NOT t."demoted"
           AND t."published_at" IS NOT NULL
           AND t."published_at" >= $4
         UNION ALL
         SELECT
           cm."author_id" AS user_id,
           to_char(cm."published_at" AT TIME ZONE $3, 'YYYY-MM-DD') AS active_day,
           cm."published_at" AS event_at
         FROM "comments" cm
         WHERE cm."status" = 'published'
           AND NOT cm."activity_phrase"
           AND NOT cm."demoted"
           AND NOT cm."collapsed"
           AND cm."published_at" IS NOT NULL
           AND cm."published_at" >= $4
       )
       SELECT
         ae."user_id"::text,
         COUNT(DISTINCT ae."active_day")::text AS score,
         MAX(ae."event_at") AS reached_at
       FROM active_events ae
       INNER JOIN "growth_accounts" ga ON ga."user_id" = ae."user_id"
       INNER JOIN "users" u ON u."id" = ae."user_id"
       WHERE ae."active_day"::date >= $1::date
         AND ae."active_day"::date <= $2::date
         AND ga."join_ranking" = true
         AND ga."show_level" = true
         AND u."status" = 'active'
         AND u."deleted_at" IS NULL
       GROUP BY ae."user_id"
       HAVING COUNT(DISTINCT ae."active_day") > 0`,
      [startDay, todayDay, cfg.timezone, startUtc],
    );
    rawRows = res.rows.map((r) => ({
      userId: r.user_id,
      score: Number(r.score),
      reachedAt: r.reached_at,
    }));
  }

  const ranked = assignCompetitionRanks(rawRows);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const revRes = await client.query<{ max_rev: string | null }>(
      `SELECT max("revision")::text AS max_rev
       FROM "rank_rows"
       WHERE "board" = $1 AND "period" = $2 AND "start_day" = $3::date`,
      [board, period, startDay],
    );
    const nextRevision = String(Number(revRes.rows[0]?.max_rev ?? "0") + 1);

    for (const row of ranked) {
      await client.query(
        `INSERT INTO "rank_rows"
           ("board", "period", "start_day", "revision", "user_id", "score", "reached_at", "rank", "created_at", "updated_at")
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $9)`,
        [
          board,
          period,
          startDay,
          nextRevision,
          row.userId,
          String(row.score),
          row.reachedAt,
          row.rank,
          now,
        ],
      );
    }

    // 清理旧版本快照（保留最新 revision，避免旧缓存膨胀）
    await client.query(
      `DELETE FROM "rank_rows"
       WHERE "board" = $1 AND "period" = $2 AND "start_day" = $3::date AND "revision" < $4`,
      [board, period, startDay, nextRevision],
    );

    await client.query("COMMIT");
    return {
      board,
      period,
      startDay,
      revision: nextRevision,
      rowCount: ranked.length,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 读取公开排行榜：
 * - 读取端实时排除：退出参榜、隐藏等级、封禁、注销用户（即使旧快照未刷新也立即不可见）
 * - 前 100 名，每页 25 条
 * - 绝不暴露精确 XP 给非公开字段；公开行字段严格对齐 docs/20
 */
async function assertBoardEnabled(
  pool: ReturnType<typeof getAppPool>,
  board: RankingBoard,
): Promise<void> {
  const res = await pool.query<{ value: unknown }>(
    `SELECT "value" FROM "settings"
     WHERE "config_key" = 'rankings:boards' AND "state" = 'published'
     ORDER BY "revision" DESC, "id" DESC
     LIMIT 1`,
  );
  const raw = res.rows[0]?.value;
  if (raw && typeof raw === "object" && (raw as Record<string, unknown>)[board] === false) {
    throw new AppError("NOT_FOUND", { message: "该排行榜当前已关闭" });
  }
}

export async function getPublicRankings(params: {
  board: RankingBoard;
  period: RankingPeriod;
  page?: number;
}): Promise<PublicRankingsPageDto> {
  validateBoardAndPeriod(params.board, params.period);
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.rankings) {
    throw new AppError("NOT_FOUND", { message: "排行榜当前未开启" });
  }
  await assertBoardEnabled(pool, params.board);

  const { day: todayDay } = await getDbClockAndDay(pool, cfg.timezone);
  const startDay = startDayForPeriod(params.period, todayDay);
  const page = Math.max(1, Math.min(4, params.page ?? 1));
  const offset = (page - 1) * RANKING_PAGE_SIZE;

  const latestRevRes = await pool.query<{ revision: string; updated_at: Date }>(
    `SELECT "revision"::text, MAX("updated_at") AS updated_at
     FROM "rank_rows"
     WHERE "board" = $1 AND "period" = $2 AND "start_day" = $3::date
     GROUP BY "revision"
     ORDER BY "revision" DESC
     LIMIT 1`,
    [params.board, params.period, startDay],
  );
  const latest = latestRevRes.rows[0];
  if (!latest) {
    return {
      board: params.board,
      period: params.period,
      startDay,
      timezone: cfg.timezone,
      updatedAt: null,
      refreshMinutes: cfg.rankRefreshMinutes,
      items: [],
      page,
      pageSize: RANKING_PAGE_SIZE,
      hasMore: false,
      total: 0,
    };
  }

  // 读取端强制 JOIN users + growth_accounts 实时过滤隐藏/退出/封禁/注销用户
  const visibleRes = await pool.query<{
    rank: number;
    score: string;
    reached_at: Date;
    user_id: string;
    username: string;
    display_name: string;
    avatar_id: string | null;
    level: number;
  }>(
    `SELECT
       rr."rank",
       rr."score"::text,
       rr."reached_at",
       u."id"::text AS user_id,
       u."username",
       u."display_name",
       u."avatar_id"::text,
       ga."level"
     FROM "rank_rows" rr
     INNER JOIN "users" u ON u."id" = rr."user_id"
     INNER JOIN "growth_accounts" ga ON ga."user_id" = rr."user_id"
     WHERE rr."board" = $1
       AND rr."period" = $2
       AND rr."start_day" = $3::date
       AND rr."revision" = $4
       AND ga."join_ranking" = true
       AND ga."show_level" = true
       AND u."status" = 'active'
       AND u."deleted_at" IS NULL
     ORDER BY rr."score" DESC, rr."reached_at" ASC, rr."user_id" ASC
     LIMIT $5`,
    [params.board, params.period, startDay, latest.revision, RANKING_MAX_ENTRIES],
  );

  // 对过滤后集合保持竞赛排名语义（排除被过滤者后的真实可见次序）
  const reranked = assignCompetitionRanks(
    visibleRes.rows.map((r) => ({
      score: Number(r.score),
      reachedAt: r.reached_at,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      avatarId: r.avatar_id,
      level: r.level,
    })),
  );

  const total = reranked.length;
  const sliced = reranked.slice(offset, offset + RANKING_PAGE_SIZE);

  return {
    board: params.board,
    period: params.period,
    startDay,
    timezone: cfg.timezone,
    updatedAt: latest.updated_at.toISOString(),
    refreshMinutes: cfg.rankRefreshMinutes,
    items: sliced.map((r) => ({
      rank: r.rank,
      score: r.score,
      displayName: r.displayName,
      avatarUrl: r.avatarId ? `/api/uploads/${r.avatarId}` : null,
      profileUrl: `/u/${encodeURIComponent(r.username)}`,
      level: r.level,
    })),
    page,
    pageSize: RANKING_PAGE_SIZE,
    hasMore: offset + RANKING_PAGE_SIZE < total,
    total,
  };
}

export interface MyRankDto {
  board: RankingBoard;
  period: RankingPeriod;
  rank: number | null;
  score: number;
  joinRanking: boolean;
  showLevel: boolean;
  updatedAt?: string;
}

/** 本人成绩（no-store，未参榜不展示公开名次）。 */
export async function getMyRank(params: {
  userId: string;
  board: RankingBoard;
  period: RankingPeriod;
}): Promise<MyRankDto> {
  validateBoardAndPeriod(params.board, params.period);
  const pool = getAppPool();
  const cfg = await getGrowthRuntimeConfig();
  if (!cfg.features.rankings) {
    throw new AppError("NOT_FOUND", { message: "排行榜当前未开启" });
  }
  await assertBoardEnabled(pool, params.board);

  const { day: todayDay } = await getDbClockAndDay(pool, cfg.timezone);
  const startDay = startDayForPeriod(params.period, todayDay);

  const [userRes, gaRes] = await Promise.all([
    pool.query<{ status: string; deleted_at: Date | null }>(
      `SELECT "status", "deleted_at" FROM "users" WHERE "id" = $1`,
      [params.userId],
    ),
    pool.query<{ show_level: boolean; join_ranking: boolean }>(
      `SELECT "show_level", "join_ranking" FROM "growth_accounts" WHERE "user_id" = $1`,
      [params.userId],
    ),
  ]);
  const userActive =
    userRes.rows[0]?.status === "active" && userRes.rows[0]?.deleted_at === null;
  const showLevel = Boolean(gaRes.rows[0]?.show_level);
  const joinRanking = userActive && showLevel && Boolean(gaRes.rows[0]?.join_ranking);

  const latestRevRes = await pool.query<{ revision: string; updated_at: Date }>(
    `SELECT "revision"::text, MAX("updated_at") AS updated_at
     FROM "rank_rows"
     WHERE "board" = $1 AND "period" = $2 AND "start_day" = $3::date
     GROUP BY "revision"
     ORDER BY "revision" DESC
     LIMIT 1`,
    [params.board, params.period, startDay],
  );
  const latest = latestRevRes.rows[0];

  if (!joinRanking || !latest) {
    return {
      board: params.board,
      period: params.period,
      rank: null,
      score: 0,
      joinRanking,
      showLevel,
      ...(latest ? { updatedAt: latest.updated_at.toISOString() } : {}),
    };
  }

  // 与 getPublicRankings 使用同一实时过滤与竞赛名次重算逻辑，避免静态快照名次漂移
  const visibleRes = await pool.query<{
    score: string;
    reached_at: Date;
    user_id: string;
  }>(
    `SELECT
       rr."score"::text,
       rr."reached_at",
       u."id"::text AS user_id
     FROM "rank_rows" rr
     INNER JOIN "users" u ON u."id" = rr."user_id"
     INNER JOIN "growth_accounts" ga ON ga."user_id" = rr."user_id"
     WHERE rr."board" = $1
       AND rr."period" = $2
       AND rr."start_day" = $3::date
       AND rr."revision" = $4
       AND ga."join_ranking" = true
       AND ga."show_level" = true
       AND u."status" = 'active'
       AND u."deleted_at" IS NULL
     ORDER BY rr."score" DESC, rr."reached_at" ASC, rr."user_id" ASC
     LIMIT $5`,
    [params.board, params.period, startDay, latest.revision, RANKING_MAX_ENTRIES],
  );
  const reranked = assignCompetitionRanks(
    visibleRes.rows.map((r) => ({
      score: Number(r.score),
      reachedAt: r.reached_at,
      userId: r.user_id,
    })),
  );
  const meRow = reranked.find((r) => r.userId === params.userId);
  return {
    board: params.board,
    period: params.period,
    rank: meRow ? meRow.rank : null,
    score: meRow ? meRow.score : 0,
    joinRanking,
    showLevel,
    updatedAt: latest.updated_at.toISOString(),
  };
}
