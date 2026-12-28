import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError, isAppError } from "@/lib/http/errors";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { reverseXpEntry } from "@/modules/growth/service";
import { enqueueNotification } from "@/modules/notifications/service";
import { recordTaskEvent } from "@/modules/tasks/service";
import type {
  BookmarkListItem,
  PaginatedResult,
  ReactionTargetType,
  ReactionValue,
  SetBookmarkInput,
  SetReactionInput,
  SetReactionResult,
  TipAwardInput,
  TipAwardResult,
  WalletBalanceSnapshot,
} from "./types";

export const TIP_AMOUNT = 1n;
export const DAILY_TIP_LIMIT = 5;
export const REPUTATION_LIKE_DELTA = 1;
export const REPUTATION_ACCEPTED_DELTA = 5;
export const IDEMPOTENCY_TTL_HOURS = 24;

function hashRequestPayload(payload: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
}

/**
 * 计算指定时区当日 [00:00:00, 次日 00:00:00) 对应的 UTC 时间区间。
 */
export function getLocalDayBoundsUtc(
  now: Date = new Date(),
  timezone = process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai",
): { startUtc: Date; endUtc: Date; dateKey: string } {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    timezone = "Asia/Shanghai";
  }

  const dateKey = formatter.format(now);
  const [y, m, d] = dateKey.split("-").map((n) => Number.parseInt(n, 10));

  const offsetFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    timeZoneName: "shortOffset",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = offsetFormatter.formatToParts(now);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+0";
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(tzPart);
  let offsetMinutes = 0;
  if (match) {
    const sign = match[1] === "-" ? -1 : 1;
    const hours = Number.parseInt(match[2] ?? "0", 10);
    const mins = Number.parseInt(match[3] ?? "0", 10);
    offsetMinutes = sign * (hours * 60 + mins);
  }

  const utcMidnight = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
  const startUtc = new Date(utcMidnight - offsetMinutes * 60_000);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60_000);
  return { startUtc, endUtc, dateKey };
}

/**
 * 按文档 05 计算回复热分：赞 + 3×打赏人数 - 1.5×反对。
 */
export function computeCommentHotScore(
  likes: number,
  awards: number,
  dislikes: number,
): string {
  const score = likes + 3 * awards - 1.5 * dislikes;
  return score.toFixed(2);
}

async function ensureUserWallet(
  client: PoolClient,
  userId: string,
): Promise<string> {
  await client.query(
    `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind")
     VALUES ($1, 0, 0, 'user')
     ON CONFLICT ("user_id") WHERE "user_id" IS NOT NULL DO NOTHING`,
    [userId],
  );
  const res = await client.query<{ id: string }>(
    `SELECT "id"::text FROM "wallets" WHERE "user_id" = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("INTERNAL_ERROR", { message: "无法初始化用户积分钱包" });
  }
  return row.id;
}

async function lockTargetContent(
  client: PoolClient,
  targetType: ReactionTargetType,
  targetId: string,
): Promise<{
  id: string;
  authorId: string;
  status: string;
  topicStatus?: string;
  topicId?: string;
  awards: number;
  floor?: number | null;
}> {
  if (targetType === "topic") {
    const res = await client.query<{
      id: string;
      author_id: string;
      status: string;
      awards: string;
    }>(
      `SELECT "id"::text, "author_id"::text, "status", "awards"::text
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row || (row.status !== "published" && row.status !== "locked")) {
      throw new AppError("NOT_FOUND", { message: "目标主题不存在或不可见" });
    }
    return {
      id: row.id,
      authorId: row.author_id,
      status: row.status,
      awards: Number(row.awards),
    };
  }

  const res = await client.query<{
    id: string;
    topic_id: string;
    author_id: string;
    status: string;
    awards: string;
    floor: string | null;
    topic_status: string;
  }>(
    `SELECT
       c."id"::text,
       c."topic_id"::text,
       c."author_id"::text,
       c."status",
       c."awards"::text,
       c."floor"::text,
       t."status" AS topic_status
     FROM "comments" c
     INNER JOIN "topics" t ON t."id" = c."topic_id"
     WHERE c."id" = $1
     FOR UPDATE OF c`,
    [targetId],
  );
  const row = res.rows[0];
  if (
    !row ||
    row.status !== "published" ||
    (row.topic_status !== "published" && row.topic_status !== "locked")
  ) {
    throw new AppError("NOT_FOUND", { message: "目标回复不存在或不可见" });
  }
  return {
    id: row.id,
    topicId: row.topic_id,
    authorId: row.author_id,
    status: row.status,
    topicStatus: row.topic_status,
    awards: Number(row.awards),
    floor: row.floor ? Number(row.floor) : null,
  };
}

/**
 * 投票（like / dislike / none 互斥），禁自投，锁目标重算计数并维护作者获赞与信誉。
 */
export async function setReaction(input: SetReactionInput): Promise<SetReactionResult> {
  const pool = getAppPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const actorRes = await client.query<{ status: string }>(
      `SELECT "status" FROM "users" WHERE "id" = $1`,
      [input.actorId],
    );
    const actor = actorRes.rows[0];
    if (!actor || actor.status === "banned" || actor.status === "closing" || actor.status === "erased") {
      throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号无法执行互动操作" });
    }
    if (actor.status === "restricted") {
      throw new AppError("ACCOUNT_RESTRICTED", { message: "账号处于受限状态，暂时无法投票" });
    }

    const target = await lockTargetContent(client, input.targetType, input.targetId);
    if (target.authorId === input.actorId) {
      throw new AppError("FORBIDDEN", { message: "不能为自己的内容投票" });
    }

    const existingVoteRes = await client.query<{
      id: string;
      value: ReactionValue;
      version: string;
    }>(
      `SELECT "id"::text, "value", "version"::text
       FROM "votes"
       WHERE "user_id" = $1 AND "kind" = $2 AND "resource_id" = $3
       FOR UPDATE`,
      [input.actorId, input.targetType, input.targetId],
    );
    const prevVote = existingVoteRes.rows[0] ?? null;
    const prevValue: ReactionValue = prevVote?.value ?? "none";
    const nextEventVersion = prevVote ? Number(prevVote.version) + 1 : 1;

    if (input.value === "none") {
      if (prevVote) {
        await client.query(`DELETE FROM "votes" WHERE "id" = $1`, [prevVote.id]);
      }
    } else if (prevVote) {
      if (prevVote.value !== input.value) {
        await client.query(
          `UPDATE "votes"
           SET "value" = $2, "version" = "version" + 1, "updated_at" = now()
           WHERE "id" = $1`,
          [prevVote.id, input.value],
        );
      }
    } else {
      await client.query(
        `INSERT INTO "votes" ("user_id", "kind", "resource_id", "value")
         VALUES ($1, $2, $3, $4)`,
        [input.actorId, input.targetType, input.targetId, input.value],
      );
    }

    const countRes = await client.query<{ likes: string; dislikes: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE "value" = 'like')::text AS likes,
         COUNT(*) FILTER (WHERE "value" = 'dislike')::text AS dislikes
       FROM "votes"
       WHERE "kind" = $1 AND "resource_id" = $2`,
      [input.targetType, input.targetId],
    );
    const likes = Number(countRes.rows[0]?.likes ?? "0");
    const dislikes = Number(countRes.rows[0]?.dislikes ?? "0");

    if (input.targetType === "topic") {
      await client.query(
        `UPDATE "topics"
         SET "likes" = $2, "dislikes" = $3, "updated_at" = now()
         WHERE "id" = $1`,
        [input.targetId, likes, dislikes],
      );
    } else {
      const hotScore = computeCommentHotScore(likes, target.awards, dislikes);
      await client.query(
        `UPDATE "comments"
         SET "likes" = $2, "dislikes" = $3, "hot_score" = $4, "updated_at" = now()
         WHERE "id" = $1`,
        [input.targetId, likes, dislikes, hotScore],
      );
    }

    // 信誉与获赞计数同步（有效获赞 +1，撤销 -1；排除自身）
    const wasLike = prevValue === "like";
    const isLike = input.value === "like";
    if (wasLike !== isLike) {
      const delta = isLike ? REPUTATION_LIKE_DELTA : -REPUTATION_LIKE_DELTA;
      const authorCheck = await client.query<{ status: string }>(
        `SELECT "status" FROM "users" WHERE "id" = $1 FOR UPDATE`,
        [target.authorId],
      );
      const authorStatus = authorCheck.rows[0]?.status;
      if (authorStatus && authorStatus !== "erased") {
        await client.query(
          `UPDATE "users"
           SET
             "received_likes" = GREATEST(0, "received_likes" + $2),
             "reputation" = "reputation" + $2,
             "updated_at" = now()
           WHERE "id" = $1`,
          [target.authorId, delta],
        );

        const sourceKey = `vote_like:${input.targetType}:${input.targetId}:u:${input.actorId}:v:${nextEventVersion}:${isLike ? "add" : "rev"}`;
        await client.query(
          `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason")
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ("source_key") DO NOTHING`,
          [
            target.authorId,
            sourceKey,
            delta,
            isLike ? "内容获得有效点赞" : "点赞撤销逆回",
          ],
        );

        // 获赞成长事件联动：新增点赞延时 24h 成熟结算；撤销点赞尝试冲正原账目
        const xpBaseKey = `like:${input.targetType}:${input.targetId}:u:${input.actorId}`;
        if (isLike) {
          const growthCfg = await getEffectiveRuntimeSection("growth");
          const matureAt = new Date(Date.now() + (growthCfg.events.matureHours ?? 24) * 3600_000);
          await client.query(
            `INSERT INTO "outbox"
               ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
             VALUES ($1, 'vote.matured', $2, $3, $4::jsonb, 'pending', 0, $5)
             ON CONFLICT ("event_key") DO NOTHING`,
            [
              `vote.matured:${xpBaseKey}:v${nextEventVersion}`,
              target.authorId,
              nextEventVersion,
              JSON.stringify({
                userId: target.authorId,
                sourceKey: xpBaseKey,
                rawXp: growthCfg.events.like.xp,
                reason: "内容获赞满期成长奖励",
              }),
              matureAt,
            ],
          );
        } else {
          await client.query("SAVEPOINT sp_rev_like_xp");
          try {
            const origXp = await client.query(
              `SELECT 1 FROM "xp_entries" WHERE "user_id" = $1 AND "source_key" = $2 LIMIT 1`,
              [target.authorId, xpBaseKey],
            );
            if (origXp.rowCount && origXp.rowCount > 0) {
              await reverseXpEntry(client, {
                userId: target.authorId,
                originalSourceKey: xpBaseKey,
                reversalSourceKey: `${xpBaseKey}:rev:v${nextEventVersion}`,
                reason: "点赞撤销冲正",
              });
            }
            await client.query("RELEASE SAVEPOINT sp_rev_like_xp");
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT sp_rev_like_xp").catch(() => {});
            await client.query("RELEASE SAVEPOINT sp_rev_like_xp").catch(() => {});
          }
        }
      }
    }

    await client.query("COMMIT");

    return {
      ok: true,
      targetType: input.targetType,
      targetId: input.targetId,
      value: input.value,
      likes,
      dislikes,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 采纳/撤销采纳信誉联动（+5 / -5），可在外层事务 client 内调用。
 */
export async function applyAcceptedReputation(
  client: PoolClient,
  params: {
    topicId: string;
    commentId: string;
    authorId: string;
    accepted: boolean;
    revisionTag: string;
  },
): Promise<void> {
  const delta = params.accepted ? REPUTATION_ACCEPTED_DELTA : -REPUTATION_ACCEPTED_DELTA;
  const sourceKey = `accept:${params.topicId}:${params.commentId}:${params.accepted ? "grant" : "revoke"}:${params.revisionTag}`;
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason")
     VALUES ($1, $2, $3, $4)
     ON CONFLICT ("source_key") DO NOTHING
     RETURNING "id"::text`,
    [
      params.authorId,
      sourceKey,
      delta,
      params.accepted ? "回答被采纳" : "采纳状态撤销逆回",
    ],
  );
  if (inserted.rows.length > 0) {
    await client.query(
      `UPDATE "users"
       SET "reputation" = "reputation" + $2, "updated_at" = now()
       WHERE "id" = $1`,
      [params.authorId, delta],
    );
  }
}

/**
 * 私有收藏（允许自收藏；取消收藏不受原内容隐藏影响）。
 */
export async function setBookmark(input: SetBookmarkInput): Promise<{ ok: true }> {
  const pool = getAppPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (!input.enabled) {
      await client.query(
        `DELETE FROM "bookmarks"
         WHERE "user_id" = $1 AND "kind" = $2 AND "resource_id" = $3`,
        [input.actorId, input.targetType, input.targetId],
      );
      await client.query("COMMIT");
      return { ok: true };
    }

    // 启用收藏前校验目标可见性
    await lockTargetContent(client, input.targetType, input.targetId);

    await client.query(
      `INSERT INTO "bookmarks" ("user_id", "kind", "resource_id")
       VALUES ($1, $2, $3)
       ON CONFLICT ("user_id", "kind", "resource_id") DO NOTHING`,
      [input.actorId, input.targetType, input.targetId],
    );

    // 推进每日收藏任务（save_today）
    await client.query("SAVEPOINT sp_task_save_today");
    try {
      await recordTaskEvent(client, {
        userId: input.actorId,
        event: "save_today",
        eventKey: `bookmark:${input.targetType}:${input.targetId}`,
        delta: 1,
      });
      await client.query("RELEASE SAVEPOINT sp_task_save_today");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_task_save_today").catch(() => {});
      await client.query("RELEASE SAVEPOINT sp_task_save_today").catch(() => {});
    }

    await client.query("COMMIT");
    return { ok: true };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 收藏列表：实时复核目标可见性，隐藏/撤回目标绝不泄漏摘要。
 */
export async function listBookmarks(
  userId: string,
  page = 1,
  pageSize = 20,
): Promise<PaginatedResult<BookmarkListItem>> {
  const pool = getAppPool();
  const safePage = Math.max(1, Math.trunc(page));
  const safeSize = Math.min(50, Math.max(1, Math.trunc(pageSize)));
  const offset = (safePage - 1) * safeSize;

  const totalRes = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM "bookmarks" WHERE "user_id" = $1`,
    [userId],
  );
  const total = Number(totalRes.rows[0]?.count ?? "0");

  const res = await pool.query<{
    id: string;
    kind: ReactionTargetType;
    resource_id: string;
    created_at: Date;
    t_id: string | null;
    t_title: string | null;
    t_status: string | null;
    t_body_md: string | null;
    t_author_name: string | null;
    t_author_username: string | null;
    t_cat_name: string | null;
    t_cat_slug: string | null;
    t_cat_color: string | null;
    c_id: string | null;
    c_topic_id: string | null;
    c_topic_title: string | null;
    c_topic_status: string | null;
    c_status: string | null;
    c_floor: string | null;
    c_body_md: string | null;
    c_author_name: string | null;
    c_author_username: string | null;
    c_cat_name: string | null;
    c_cat_slug: string | null;
    c_cat_color: string | null;
  }>(
    `SELECT
       b."id"::text,
       b."kind",
       b."resource_id"::text,
       b."created_at",
       t."id"::text AS t_id,
       t."title" AS t_title,
       t."status" AS t_status,
       LEFT(t."body_md", 160) AS t_body_md,
       tu."display_name" AS t_author_name,
       tu."username" AS t_author_username,
       tc."name" AS t_cat_name,
       tc."slug" AS t_cat_slug,
       tc."color" AS t_cat_color,
       c."id"::text AS c_id,
       c."topic_id"::text AS c_topic_id,
       ct."title" AS c_topic_title,
       ct."status" AS c_topic_status,
       c."status" AS c_status,
       c."floor"::text AS c_floor,
       LEFT(c."body_md", 160) AS c_body_md,
       cu."display_name" AS c_author_name,
       cu."username" AS c_author_username,
       cc."name" AS c_cat_name,
       cc."slug" AS c_cat_slug,
       cc."color" AS c_cat_color
     FROM "bookmarks" b
     LEFT JOIN "topics" t ON b."kind" = 'topic' AND t."id" = b."resource_id"
     LEFT JOIN "users" tu ON tu."id" = t."author_id"
     LEFT JOIN "categories" tc ON tc."id" = t."category_id"
     LEFT JOIN "comments" c ON b."kind" = 'comment' AND c."id" = b."resource_id"
     LEFT JOIN "topics" ct ON ct."id" = c."topic_id"
     LEFT JOIN "users" cu ON cu."id" = c."author_id"
     LEFT JOIN "categories" cc ON cc."id" = ct."category_id"
     WHERE b."user_id" = $1
     ORDER BY b."created_at" DESC, b."id" DESC
     LIMIT $2 OFFSET $3`,
    [userId, safeSize, offset],
  );

  const items: BookmarkListItem[] = res.rows.map((r) => {
    if (r.kind === "topic") {
      const available =
        r.t_id !== null && (r.t_status === "published" || r.t_status === "locked");
      return {
        id: r.id,
        targetType: "topic",
        targetId: r.resource_id,
        createdAt: r.created_at.toISOString(),
        available,
        title: available ? r.t_title ?? "无标题主题" : "此内容已不可见",
        excerpt: available ? (r.t_body_md ?? "").replace(/\s+/g, " ").trim() : "",
        link: available ? `/t/${r.resource_id}` : "/bookmarks",
        authorName: available ? r.t_author_name : null,
        authorUsername: available ? r.t_author_username : null,
        categoryName: available ? r.t_cat_name : null,
        categorySlug: available ? r.t_cat_slug : null,
        categoryColor: available ? r.t_cat_color : null,
        floor: null,
      };
    }

    const available =
      r.c_id !== null &&
      r.c_status === "published" &&
      (r.c_topic_status === "published" || r.c_topic_status === "locked");
    const floor = r.c_floor ? Number(r.c_floor) : null;
    const commentPage = floor && floor > 0 ? Math.floor((floor - 1) / 30) + 1 : 1;
    const link =
      available && r.c_topic_id && floor
        ? `/t/${r.c_topic_id}${commentPage > 1 ? `?page=${commentPage}` : ""}#floor-${floor}`
        : "/bookmarks";

    return {
      id: r.id,
      targetType: "comment",
      targetId: r.resource_id,
      createdAt: r.created_at.toISOString(),
      available,
      title: available ? r.c_topic_title ?? "主题回复" : "此回复已不可见",
      excerpt: available ? (r.c_body_md ?? "").replace(/\s+/g, " ").trim() : "",
      link,
      authorName: available ? r.c_author_name : null,
      authorUsername: available ? r.c_author_username : null,
      categoryName: available ? r.c_cat_name : null,
      categorySlug: available ? r.c_cat_slug : null,
      categoryColor: available ? r.c_cat_color : null,
      floor: available ? floor : null,
    };
  });

  return {
    items,
    page: safePage,
    pageSize: safeSize,
    hasMore: offset + items.length < total,
    total,
  };
}

/**
 * 双分录积分打赏（固定 1 点，非沙盒，每人每目标一次，每日最多 5 点）：
 * - 按 wallet ID 升序 FOR UPDATE 加锁，彻底防死锁
 * - 强制 Idempotency-Key 防双扣（同键不同参返回 409 IDEMPOTENCY_CONFLICT）
 * - 余额不足返回 409 INSUFFICIENT_POINTS，绝不透支或出现负余额
 * - entries 满足 SUM(delta) = 0 并由 PG 延迟触发器兜底校验
 */
export async function tipWithPoint(input: TipAwardInput): Promise<TipAwardResult> {
  const pool = getAppPool();
  const client = await pool.connect();

  const scope = `u:${input.actorId}:POST:/api/awards`;
  const requestHash = hashRequestPayload({
    targetType: input.targetType,
    targetId: input.targetId,
  });

  try {
    await client.query("BEGIN");

    // 0. 同主体+幂等键事务级咨询锁，保证并发同键请求严格串行并安全回放
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [`${scope}:${input.idempotencyKey}`],
    );

    // 1. 先检查幂等记录（支持并发同键重复提交安全回放）
    const existingIdem = await client.query<{
      request_hash: string;
      result_ref: string;
      expires_at: Date;
    }>(
      `SELECT "request_hash", "result_ref", "expires_at"
       FROM "idempotency"
       WHERE "scope" = $1 AND "idem_key" = $2
       FOR UPDATE`,
      [scope, input.idempotencyKey],
    );
    const prevIdem = existingIdem.rows[0];
    if (prevIdem && prevIdem.expires_at.getTime() > Date.now()) {
      if (prevIdem.request_hash !== requestHash) {
        throw new AppError("IDEMPOTENCY_CONFLICT");
      }
      const parsed = JSON.parse(prevIdem.result_ref) as {
        id: string;
        version: number;
        status: "completed";
      };
      await client.query("COMMIT");
      return { ...parsed, replayed: true };
    }

    // 2. 核验打赏者状态与沙盒期
    const actorRes = await client.query<{
      status: string;
      sandbox_until: Date;
    }>(
      `SELECT "status", "sandbox_until"
       FROM "users"
       WHERE "id" = $1`,
      [input.actorId],
    );
    const actor = actorRes.rows[0];
    if (!actor || actor.status === "banned" || actor.status === "closing" || actor.status === "erased") {
      throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号无法发起打赏" });
    }
    if (actor.status === "restricted") {
      throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号处于受限状态，暂时无法打赏" });
    }
    if (actor.sandbox_until.getTime() > Date.now()) {
      throw new AppError("SANDBOX_RESTRICTED", {
        message: "新注册账号处于保护沙盒期内，暂不支持积分打赏",
      });
    }

    // 3. 锁定目标并校验可见性、禁自赏
    const target = await lockTargetContent(client, input.targetType, input.targetId);
    if (target.authorId === input.actorId) {
      throw new AppError("FORBIDDEN", { message: "不能打赏自己的内容" });
    }

    // 4. 确保双方钱包存在，并按 wallet ID 数值升序加锁防死锁
    const fromWalletId = await ensureUserWallet(client, input.actorId);
    const toWalletId = await ensureUserWallet(client, target.authorId);
    if (fromWalletId === toWalletId) {
      throw new AppError("FORBIDDEN", { message: "不能打赏自己的内容" });
    }

    const lockIds =
      BigInt(fromWalletId) < BigInt(toWalletId)
        ? [fromWalletId, toWalletId]
        : [toWalletId, fromWalletId];

    const walletsRes = await client.query<{
      id: string;
      balance: string;
      frozen: string;
      kind: string;
    }>(
      `SELECT "id"::text, "balance"::text, "frozen"::text, "kind"
       FROM "wallets"
       WHERE "id" = ANY($1::bigint[])
       ORDER BY "id" ASC
       FOR UPDATE`,
      [lockIds],
    );

    const fromWallet = walletsRes.rows.find((w) => w.id === fromWalletId);
    const toWallet = walletsRes.rows.find((w) => w.id === toWalletId);
    if (!fromWallet || !toWallet) {
      throw new AppError("INTERNAL_ERROR", { message: "钱包锁获取失败" });
    }

    // 5. 校验同一打赏者对同一目标仅限一次（配合 partial unique index 兜底）
    const dupRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "transfers"
       WHERE "from_id" = $1 AND "kind" = 'tip' AND "resource_id" = $2`,
      [fromWalletId, input.targetId],
    );
    if (dupRes.rows.length > 0) {
      throw new AppError("VERSION_CONFLICT", {
        message: "每条内容每人最多打赏 1 次",
      });
    }

    // 6. 校验当日打赏上限（已锁定 fromWallet，串行化防并发穿透）
    const { startUtc, endUtc } = getLocalDayBoundsUtc(new Date(), input.timezone);
    const dailyRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "transfers"
       WHERE "from_id" = $1
         AND "kind" = 'tip'
         AND "created_at" >= $2
         AND "created_at" < $3`,
      [fromWalletId, startUtc, endUtc],
    );
    const usedToday = Number(dailyRes.rows[0]?.count ?? "0");
    if (usedToday >= DAILY_TIP_LIMIT) {
      throw new AppError("RATE_LIMITED", {
        message: `每日最多打赏 ${DAILY_TIP_LIMIT} 点积分，请明日再试`,
      });
    }

    // 7. 校验可用余额（绝不允许负数或动用冻结额）
    const available = BigInt(fromWallet.balance) - BigInt(fromWallet.frozen);
    if (available < TIP_AMOUNT) {
      throw new AppError("INSUFFICIENT_POINTS", {
        message: "可用积分不足，无法完成打赏",
      });
    }

    // 8. 写入双分录转账 + 更新钱包余额
    const transferIdemKey = `tip:${input.actorId}:${input.targetType}:${input.targetId}:${input.idempotencyKey}`;
    const transferRes = await client.query<{ id: string; version: string }>(
      `INSERT INTO "transfers" ("idem_key", "from_id", "to_id", "amount", "kind", "resource_id")
       VALUES ($1, $2, $3, $4, 'tip', $5)
       RETURNING "id"::text, "version"::text`,
      [transferIdemKey, fromWalletId, toWalletId, TIP_AMOUNT.toString(), input.targetId],
    );
    const transfer = transferRes.rows[0]!;

    await client.query(
      `INSERT INTO "entries" ("transfer_id", "wallet_id", "delta")
       VALUES ($1, $2, $3), ($1, $4, $5)`,
      [transfer.id, fromWalletId, (-TIP_AMOUNT).toString(), toWalletId, TIP_AMOUNT.toString()],
    );

    await client.query(
      `UPDATE "wallets"
       SET "balance" = "balance" - $2, "version" = "version" + 1, "updated_at" = now()
       WHERE "id" = $1`,
      [fromWalletId, TIP_AMOUNT.toString()],
    );
    await client.query(
      `UPDATE "wallets"
       SET "balance" = "balance" + $2, "version" = "version" + 1, "updated_at" = now()
       WHERE "id" = $1`,
      [toWalletId, TIP_AMOUNT.toString()],
    );

    // 9. 更新内容打赏人数计数（回复同步重算热分）
    if (input.targetType === "topic") {
      await client.query(
        `UPDATE "topics"
         SET "awards" = "awards" + 1, "updated_at" = now()
         WHERE "id" = $1`,
        [input.targetId],
      );
    } else {
      const nextAwards = target.awards + 1;
      const likesDislikesRes = await client.query<{ likes: string; dislikes: string }>(
        `SELECT "likes"::text, "dislikes"::text FROM "comments" WHERE "id" = $1`,
        [input.targetId],
      );
      const cLikes = Number(likesDislikesRes.rows[0]?.likes ?? "0");
      const cDislikes = Number(likesDislikesRes.rows[0]?.dislikes ?? "0");
      const hotScore = computeCommentHotScore(cLikes, nextAwards, cDislikes);
      await client.query(
        `UPDATE "comments"
         SET "awards" = "awards" + 1, "hot_score" = $2, "updated_at" = now()
         WHERE "id" = $1`,
        [input.targetId, hotScore],
      );
    }

    const resultPayload = {
      id: transfer.id,
      version: Number(transfer.version),
      status: "completed" as const,
    };

    // 10. 持久化幂等结果（24 小时）与 outbox 事件
    await client.query(
      `INSERT INTO "idempotency" ("scope", "idem_key", "request_hash", "result_ref", "status", "expires_at")
       VALUES ($1, $2, $3, $4, 'completed', now() + interval '24 hours')
       ON CONFLICT ("scope", "idem_key") DO UPDATE
         SET "request_hash" = EXCLUDED."request_hash",
             "result_ref" = EXCLUDED."result_ref",
             "status" = EXCLUDED."status",
             "expires_at" = EXCLUDED."expires_at",
             "updated_at" = now()`,
      [scope, input.idempotencyKey, requestHash, JSON.stringify(resultPayload)],
    );

    await client.query(
      `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "next_at")
       VALUES ($1, 'award.tipped', $2, 1, $3::jsonb, 'pending', now())
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `award.tipped:${transfer.id}`,
        transfer.id,
        JSON.stringify({
          transferId: transfer.id,
          fromUserId: input.actorId,
          toUserId: target.authorId,
          targetType: input.targetType,
          targetId: input.targetId,
          amount: 1,
        }),
      ],
    );

    // 实时写入打赏站内通知（award）
    const awardLink =
      input.targetType === "topic"
        ? `/t/${input.targetId}`
        : target.topicId && target.floor
          ? `/t/${target.topicId}${target.floor > 30 ? `?page=${Math.ceil(target.floor / 30)}` : ""}#floor-${target.floor}`
          : "/me/wallet";
    await enqueueNotification(
      {
        recipientId: target.authorId,
        actorId: input.actorId,
        eventKey: `award.tipped:${transfer.id}`,
        kind: "award",
        target: {
          topicId: input.targetType === "topic" ? input.targetId : target.topicId,
          commentId: input.targetType === "comment" ? input.targetId : undefined,
          floor: target.floor ?? undefined,
          title: "收到 1 点积分打赏",
          excerpt: `你的${input.targetType === "comment" ? "回复" : "主题"}收到了 1 点打赏。`,
          link: awardLink,
        },
      },
      client,
    );

    await client.query("COMMIT");
    return { ...resultPayload, replayed: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (isAppError(err)) throw err;

    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr?.code === "23505" && pgErr.constraint === "transfers_tip_uq") {
      throw new AppError("VERSION_CONFLICT", {
        message: "每条内容每人最多打赏 1 次",
      });
    }
    if (pgErr?.code === "23505" && pgErr.constraint === "idempotency_scope_idem_key_uq") {
      throw new AppError("IDEMPOTENCY_CONFLICT", {
        message: "并发重复提交正在处理，请使用相同幂等键重试",
      });
    }
    if (pgErr?.code === "23514" && pgErr.constraint === "wallets_kind_balance_chk") {
      throw new AppError("INSUFFICIENT_POINTS", {
        message: "可用积分不足，无法完成打赏",
      });
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 读取当前用户的积分钱包余额与今日打赏额度。
 */
export async function getWalletSnapshot(
  userId: string,
  timezone?: string,
): Promise<WalletBalanceSnapshot> {
  const pool = getAppPool();
  const client = await pool.connect();
  try {
    const walletId = await ensureUserWallet(client, userId);
    const { startUtc, endUtc } = getLocalDayBoundsUtc(new Date(), timezone);
    // 避免同一 PoolClient 并发 query 触发 pg 弃用告警（RC2-OPS-06）
    const walletRes = await client.query<{ balance: string; frozen: string }>(
      `SELECT "balance"::text, "frozen"::text FROM "wallets" WHERE "id" = $1`,
      [walletId],
    );
    const userRes = await client.query<{ sandbox_until: Date }>(
      `SELECT "sandbox_until" FROM "users" WHERE "id" = $1`,
      [userId],
    );
    const dailyRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "transfers"
       WHERE "from_id" = $1
         AND "kind" = 'tip'
         AND "created_at" >= $2
         AND "created_at" < $3`,
      [walletId, startUtc, endUtc],
    );
    const balance = BigInt(walletRes.rows[0]?.balance ?? "0");
    const frozen = BigInt(walletRes.rows[0]?.frozen ?? "0");
    const available = balance > frozen ? balance - frozen : 0n;
    const sandboxUntil = userRes.rows[0]?.sandbox_until;

    return {
      walletId,
      balance: balance.toString(),
      frozen: frozen.toString(),
      available: available.toString(),
      dailyTipsUsed: Number(dailyRes.rows[0]?.count ?? "0"),
      dailyTipsLimit: DAILY_TIP_LIMIT,
      sandboxRestricted: Boolean(sandboxUntil && sandboxUntil.getTime() > Date.now()),
    };
  } finally {
    client.release();
  }
}
