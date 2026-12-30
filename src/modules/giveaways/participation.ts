import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { buildFloorLocation } from "@/modules/community/comments";
import type { EntryDto, GiveawayState } from "@/contracts/giveaways";
import type { ParticipationDto } from "@/contracts/roles";
import { assertGiveawaysFeatureEnabled, parseRulesSnapshot } from "./service";

const TICKET_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateTicketCode(): string {
  const bytes = crypto.randomBytes(10);
  let out = "T-";
  for (let i = 0; i < 10; i++) {
    out += TICKET_ALPHABET[bytes[i]! % TICKET_ALPHABET.length];
  }
  return out;
}

export function maskTicket(ticket: string): string {
  if (ticket.length <= 6) return `${ticket.slice(0, 2)}***`;
  return `${ticket.slice(0, 4)}****${ticket.slice(-2)}`;
}

export function maskDisplayName(name: string): string {
  const chars = [...name.trim()];
  if (chars.length === 0) return "已注销";
  if (chars.length === 1) return `${chars[0]}*`;
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${"*".repeat(Math.min(3, chars.length - 2))}${chars[chars.length - 1]}`;
}

export interface LockedGiveawayForEntry {
  id: string;
  owner_id: string;
  reviewer_id: string | null;
  topic_id: string | null;
  topic_author_id: string | null;
  official: boolean;
  entry_mode: "button" | "comment" | "phrase" | "keyword";
  allow_op: boolean;
  result_visibility: "masked" | "public_floor";
  state: GiveawayState;
  starts_at: Date;
  closes_at: Date;
  max_entries: number;
  rules_revision: string;
  rules_snapshot: unknown;
}

/**
 * 校验参抽用户资格（假定调用方已在同一事务中按锁序锁定了主题与活动）。
 */
export async function assertParticipantEligible(
  client: DbQueryable,
  giveaway: LockedGiveawayForEntry,
  userId: string,
  dbNow: Date,
): Promise<void> {
  // 锁用户行
  const userRes = await client.query<{
    status: string;
    created_at: Date;
    level: number | null;
  }>(
    `SELECT u."status", u."created_at", ga."level"
     FROM "users" u
     LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
     WHERE u."id" = $1
     FOR UPDATE OF u`,
    [userId],
  );
  const u = userRes.rows[0];
  if (!u || u.status === "closing" || u.status === "erased") {
    throw new AppError("ENTRY_INELIGIBLE", { message: "账号状态不支持报名" });
  }
  if (u.status === "banned" || u.status === "restricted") {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号处于受限或封禁状态，无法参与抽奖" });
  }

  // 检查生效限制
  const restrictRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "restrictions"
     WHERE "user_id" = $1
       AND "revoked_at" IS NULL
       AND "starts_at" <= $2
       AND ("ends_at" IS NULL OR "ends_at" > $2)`,
    [userId, dbNow],
  );
  if (Number(restrictRes.rows[0]?.cnt ?? 0) > 0) {
    throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号存在生效限制，无法参与抽奖" });
  }

  // 发起人与审核人始终不得参抽（docs/18, docs/21, docs/22）
  if (giveaway.owner_id === userId) {
    throw new AppError("ENTRY_INELIGIBLE", { message: "活动发起人不得参加本人发起的活动" });
  }
  if (giveaway.reviewer_id && giveaway.reviewer_id === userId) {
    throw new AppError("ENTRY_INELIGIBLE", { message: "活动审核人不得参加本人审核的活动" });
  }

  // 楼主参与开关校验
  if (giveaway.topic_author_id && giveaway.topic_author_id === userId && !giveaway.allow_op) {
    throw new AppError("OP_NOT_ALLOWED", { message: "当前活动不允许楼主本人参与" });
  }

  const snap = parseRulesSnapshot(giveaway.rules_snapshot);
  const minLevel = snap?.eligibility?.minLevel ?? 1;
  const minAccountDays = snap?.eligibility?.minAccountDays ?? 0;

  const userLevel = u.level ?? 1;
  if (userLevel < minLevel) {
    throw new AppError("LEVEL_REQUIRED", {
      message: `需达到 Lv.${minLevel} 方可报名（当前 Lv.${userLevel}）`,
      details: { minLevel, currentLevel: userLevel },
    });
  }

  const accountDays = Math.floor((dbNow.getTime() - u.created_at.getTime()) / (24 * 60 * 60 * 1000));
  if (accountDays < minAccountDays) {
    throw new AppError("ENTRY_INELIGIBLE", {
      message: `需注册满 ${minAccountDays} 日方可报名（当前已注册 ${Math.max(0, accountDays)} 日）`,
      details: { minAccountDays, currentDays: Math.max(0, accountDays) },
    });
  }
}

/**
 * 按钮模式报名（POST /api/giveaways/[id]/enter）：
 * - 评论模式直接返回 409 ENTRY_METHOD_MISMATCH（R016）
 * - 事务锁序：主题（若有）→ 活动 → 用户 → 报名
 * - 同账号重试返回同一票号不多占名额；退出后重入复用同一记录并重查配额
 */
export async function enterGiveawayByButton(params: {
  actor: AuthActor;
  giveawayId: string;
  rulesRevision: number;
  requestId: string;
  now?: Date;
}): Promise<EntryDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const userId = params.actor.id;
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 获取 DB 时间
    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 强制校验抽奖功能开关（默认关闭 / 灾备对账冻结保护）
    await assertGiveawaysFeatureEnabled(client, {
      actionLabel: "提交报名",
    });

    // 预读 topic_id 以保证锁序：主题 → 活动 → 用户 → 报名
    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    if (!metaRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }

    let topicAuthorId: string | null = null;
    if (metaRes.rows[0].topic_id) {
      const tRes = await client.query<{ author_id: string; status: string }>(
        `SELECT "author_id"::text, "status" FROM "topics" WHERE "id" = $1 FOR UPDATE`,
        [metaRes.rows[0].topic_id],
      );
      if (tRes.rows[0]?.status !== "published") {
        throw new AppError("NOT_FOUND", { message: "关联主题不可见" });
      }
      topicAuthorId = tRes.rows[0].author_id;
    }

    const gaRes = await client.query<LockedGiveawayForEntry>(
      `SELECT
         "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text,
         "official", "entry_mode", "allow_op", "result_visibility",
         "state", "starts_at", "closes_at", "max_entries",
         "rules_revision"::text, "rules_snapshot"
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const gaRow = gaRes.rows[0];
    if (!gaRow) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    const ga: LockedGiveawayForEntry = { ...gaRow, topic_author_id: topicAuthorId };

    // 评论模式调用按钮 /enter 必须返回 409 ENTRY_METHOD_MISMATCH（R016）
    if (ga.entry_mode !== "button") {
      throw new AppError("ENTRY_METHOD_MISMATCH", {
        message: "当前活动为评论参与模式，请在关联主题下发表合规回复同步报名",
        details: { entryMode: ga.entry_mode, topicId: ga.topic_id },
      });
    }

    if (ga.state !== "open" || dbNow.getTime() < ga.starts_at.getTime() || dbNow.getTime() >= ga.closes_at.getTime()) {
      throw new AppError("ENTRY_CLOSED", {
        message: "活动未开放或已截止报名",
        details: { state: ga.state },
      });
    }

    const currentRevision = Number(ga.rules_revision);
    if (params.rulesRevision !== currentRevision) {
      throw new AppError("RULES_CHANGED", {
        message: "活动规则版本已变更，请重新阅读规则后报名",
        details: { currentRevision, submittedRevision: params.rulesRevision },
      });
    }

    // 锁用户并核资格
    await assertParticipantEligible(client, ga, userId, dbNow);

    // 查既有报名记录
    const existingRes = await client.query<{
      id: string;
      ticket: string;
      state: string;
      eligible: boolean;
      entered_at: Date;
    }>(
      `SELECT "id"::text, "ticket", "state", "eligible", "entered_at"
       FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "user_id" = $2
       FOR UPDATE`,
      [ga.id, userId],
    );
    const existing = existingRes.rows[0];

    // 重试幂等：已有效报名返回同一票号
    if (existing && existing.state === "entered" && existing.eligible) {
      await client.query("COMMIT");
      return {
        ticket: existing.ticket,
        state: existing.state,
        enteredAt: existing.entered_at.toISOString(),
      };
    }

    // 校验名额
    const countRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "state" = 'entered' AND "eligible" = true`,
      [ga.id],
    );
    if (Number(countRes.rows[0]?.cnt ?? 0) >= ga.max_entries) {
      throw new AppError("ENTRY_FULL", { message: "活动参与名额已满" });
    }

    let ticket: string;
    let enteredAt = dbNow;
    if (existing) {
      ticket = existing.ticket;
      const upd = await client.query<{ entered_at: Date }>(
        `UPDATE "giveaway_entries"
         SET "state" = 'entered',
             "eligible" = true,
             "rules_revision" = $3,
             "accepted_at" = $4,
             "entered_at" = $4,
             "reason" = NULL,
             "version" = "version" + 1,
             "updated_at" = $4
         WHERE "id" = $1 AND "user_id" = $2
         RETURNING "entered_at"`,
        [existing.id, userId, String(currentRevision), dbNow],
      );
      enteredAt = upd.rows[0]!.entered_at;
    } else {
      ticket = generateTicketCode();
      await client.query(
        `INSERT INTO "giveaway_entries"
           ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
            "entered_at", "rules_revision", "accepted_at", "state", "eligible",
            "created_at", "updated_at")
         VALUES ($1, $2, $3, NULL, NULL, $4, $5, $4, 'entered', true, $4, $4)`,
        [ga.id, userId, ticket, dbNow, String(currentRevision)],
      );
    }

    const eventKey = `enter:${ga.id}:${userId}:${dbNow.getTime()}:${crypto.randomBytes(4).toString("hex")}`;
    await client.query(
      `INSERT INTO "entry_events"
         ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
       VALUES ($1, $2, NULL, NULL, $3, 'entered', 'button_enter', $4)`,
      [ga.id, userId, eventKey, dbNow],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'giveaway.entered', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `giveaway.entered:${ga.id}:${userId}:${dbNow.getTime()}`,
        ga.id,
        JSON.stringify({ giveawayId: ga.id, userId, mode: "button" }),
        dbNow,
      ],
    );

    await client.query("COMMIT");
    return {
      ticket,
      state: "entered",
      enteredAt: enteredAt.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 退出报名并取消全部待审意图（DELETE /api/giveaways/[id]/enter，适用于所有模式，R021）：
 * - 不删除评论
 * - 撤销后即使待审评论之后通过审核也不入池
 */
export async function withdrawGiveawayEntry(params: {
  actor: AuthActor;
  giveawayId: string;
  requestId: string;
  now?: Date;
}): Promise<{ ok: boolean; cancelledIntents: number; withdrawnEntry: boolean }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const userId = params.actor.id;
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 锁序：主题 → 活动 → 用户 → 意图 → 报名
    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    if (!metaRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    if (metaRes.rows[0].topic_id) {
      await client.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [metaRes.rows[0].topic_id]);
    }

    const gaRes = await client.query<{
      id: string;
      state: GiveawayState;
      closes_at: Date;
    }>(
      `SELECT "id"::text, "state", "closes_at" FROM "giveaways" WHERE "id" = $1 FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0]!;

    // 截止后禁止自愿退出（docs/22）
    if (
      dbNow.getTime() >= ga.closes_at.getTime() ||
      ["frozen", "drawn", "fulfilling", "closed"].includes(ga.state)
    ) {
      throw new AppError("ENTRY_CLOSED", {
        message: "活动已截止或进入冻结开奖阶段，不可自愿退出",
      });
    }

    await client.query(`SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE`, [userId]);

    // 取消全部待审意图（R021：撤回后即使通过审核也不入池）
    const intentsRes = await client.query(
      `UPDATE "entry_intents"
       SET "status" = 'withdrawn',
           "reason" = 'user_withdrawn',
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "giveaway_id" = $1
         AND "user_id" = $2
         AND "status" = 'pending'`,
      [ga.id, userId, dbNow],
    );
    const cancelledIntents = intentsRes.rowCount ?? 0;

    // 撤回既有报名（不删除评论）
    const entryRes = await client.query<{ id: string; state: string }>(
      `SELECT "id"::text, "state"
       FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "user_id" = $2
       FOR UPDATE`,
      [ga.id, userId],
    );
    let withdrawnEntry = false;
    if (entryRes.rows[0] && entryRes.rows[0].state !== "withdrawn") {
      await client.query(
        `UPDATE "giveaway_entries"
         SET "state" = 'withdrawn',
             "eligible" = false,
             "source_comment_id" = NULL,
             "source_version" = NULL,
             "reason" = 'user_withdrawn',
             "version" = "version" + 1,
             "updated_at" = $2
         WHERE "id" = $1`,
        [entryRes.rows[0].id, dbNow],
      );
      withdrawnEntry = true;
    }

    if (cancelledIntents > 0 || withdrawnEntry) {
      const eventKey = `withdraw:${ga.id}:${userId}:${dbNow.getTime()}:${crypto.randomBytes(4).toString("hex")}`;
      await client.query(
        `INSERT INTO "entry_events"
           ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
         VALUES ($1, $2, NULL, NULL, $3, 'withdrawn', 'user_withdrawn', $4)`,
        [ga.id, userId, eventKey, dbNow],
      );
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.entry.withdraw', $2, '用户主动退出报名并取消待审意图', $3::jsonb, $4, 'ok')`,
      [
        userId,
        `giveaway:${ga.id}`,
        JSON.stringify({ cancelledIntents, withdrawnEntry }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return { ok: true, cancelledIntents, withdrawnEntry };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 查询本人在指定活动中的参与详情（private, no-store；绝不泄漏他人票号或原楼）。
 */
export async function getMyGiveawayParticipation(params: {
  actor: AuthActor;
  giveawayId: string;
}): Promise<ParticipationDto> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const db = getAppPool();

  const gaRes = await db.query<{ id: string; topic_id: string | null; state: GiveawayState }>(
    `SELECT "id"::text, "topic_id"::text, "state" FROM "giveaways" WHERE "id" = $1`,
    [params.giveawayId],
  );
  const ga = gaRes.rows[0];
  if (!ga) {
    throw new AppError("NOT_FOUND", { message: "活动不存在" });
  }

  const entryRes = await db.query<{
    ticket: string;
    state: string;
    eligible: boolean;
    reason: string | null;
    source_comment_id: string | null;
    floor: string | null;
  }>(
    `SELECT
       ge."ticket", ge."state", ge."eligible", ge."reason",
       ge."source_comment_id"::text, c."floor"::text
     FROM "giveaway_entries" ge
     LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
     WHERE ge."giveaway_id" = $1 AND ge."user_id" = $2`,
    [ga.id, params.actor.id],
  );
  const entry = entryRes.rows[0];

  if (entry && entry.state !== "withdrawn") {
    const floorNum = entry.floor ? Number(entry.floor) : undefined;
    const sourceUrl = floorNum && ga.topic_id ? buildFloorLocation(ga.topic_id, floorNum) : undefined;
    const state =
      entry.state === "entered" ||
      entry.state === "ineligible" ||
      entry.state === "review" ||
      entry.state === "frozen" ||
      entry.state === "won" ||
      entry.state === "not_selected"
        ? entry.state
        : "entered";
    return {
      state,
      ticket: entry.ticket,
      ...(floorNum ? { sourceFloor: floorNum } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
      canReenter: state === "ineligible" && ga.state === "open",
    };
  }

  // 检查是否有待审意图
  const pendingRes = await db.query<{ id: string }>(
    `SELECT "id"::text
     FROM "entry_intents"
     WHERE "giveaway_id" = $1 AND "user_id" = $2 AND "status" = 'pending'
     LIMIT 1`,
    [ga.id, params.actor.id],
  );
  if (pendingRes.rows[0]) {
    return {
      state: "pending",
      reason: "评论待审，暂未报名，审核通过且在有效期内将自动入池",
      canReenter: false,
    };
  }

  if (entry && entry.state === "withdrawn") {
    return {
      state: "withdrawn",
      reason: entry.reason ?? "已主动退出",
      canReenter: ga.state === "open",
    };
  }

  return {
    state: "none",
    canReenter: ga.state === "open",
  };
}

/**
 * 个人活动中心查询（/me/giveaways：entered 我参与 / hosted 我发起 / awards 待领取）。
 */
const HOSTED_STATE_SET = new Set<GiveawayState>([
  "draft",
  "submitted",
  "rejected",
  "scheduled",
  "open",
  "paused",
  "frozen",
  "drawn",
  "fulfilling",
  "closed",
  "cancelled",
]);

const AWARD_STATE_SET = new Set([
  "offered",
  "claimed",
  "delivered",
  "declined",
  "expired",
  "unclaimed",
]);

const ENTRY_STATE_SET = new Set([
  "entered",
  "pending",
  "withdrawn",
  "disqualified",
]);

export async function listAccountGiveaways(params: {
  actor: AuthActor;
  tab: "entered" | "hosted" | "awards";
  state?: string;
  page?: number;
  pageSize?: number;
}) {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;
  const rawState = params.state?.trim() || undefined;

  if (params.tab === "hosted") {
    const validState = rawState && HOSTED_STATE_SET.has(rawState as GiveawayState) ? rawState : undefined;
    const whereSql = validState ? `WHERE g."owner_id" = $1 AND g."state" = $2` : `WHERE g."owner_id" = $1`;
    const filterArgs = validState ? [params.actor.id, validState] : [params.actor.id];
    const countRes = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "giveaways" g ${whereSql}`,
      filterArgs,
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);
    const res = await db.query<{
      id: string;
      title: string;
      state: GiveawayState;
      entry_mode: string;
      official: boolean;
      topic_id: string | null;
      starts_at: Date;
      closes_at: Date;
      draw_at: Date;
      rules_revision: string;
      version: string;
      entry_count: string;
    }>(
      `SELECT
         g."id"::text, g."title", g."state", g."entry_mode", g."official",
         g."topic_id"::text, g."starts_at", g."closes_at", g."draw_at",
         g."rules_revision"::text, g."version"::text,
         (SELECT count(*)::text FROM "giveaway_entries" ge WHERE ge."giveaway_id" = g."id" AND ge."state" = 'entered' AND ge."eligible" = true) AS entry_count
       FROM "giveaways" g
       ${whereSql}
       ORDER BY g."created_at" DESC, g."id" DESC
       LIMIT $${filterArgs.length + 1} OFFSET $${filterArgs.length + 2}`,
      [...filterArgs, pageSize, offset],
    );
    return {
      items: res.rows.map((r) => ({
        id: r.id,
        title: r.title,
        state: r.state,
        entryMode: r.entry_mode,
        official: r.official,
        topicId: r.topic_id,
        startsAt: r.starts_at.toISOString(),
        closesAt: r.closes_at.toISOString(),
        drawAt: r.draw_at.toISOString(),
        rulesRevision: Number(r.rules_revision),
        version: Number(r.version),
        entryCount: Number(r.entry_count),
      })),
      page,
      pageSize,
      hasMore: offset + res.rows.length < total,
      total,
    };
  }

  if (params.tab === "awards") {
    const validState = rawState && AWARD_STATE_SET.has(rawState) ? rawState : undefined;
    const whereSql = validState
      ? `WHERE ge."user_id" = $1 AND a."status" = $2`
      : `WHERE ge."user_id" = $1`;
    const filterArgs = validState ? [params.actor.id, validState] : [params.actor.id];
    const countRes = await db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       ${whereSql}`,
      filterArgs,
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);
    const res = await db.query<{
      id: string;
      giveaway_id: string;
      giveaway_title: string;
      status: string;
      round: number;
      label: string;
      expires_at: Date;
    }>(
      `SELECT
         a."id"::text, a."giveaway_id"::text, g."title" AS giveaway_title,
         a."status", a."round", pu."label", a."expires_at"
       FROM "awards" a
       INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
       INNER JOIN "giveaways" g ON g."id" = a."giveaway_id"
       INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
       ${whereSql}
       ORDER BY a."expires_at" ASC, a."id" DESC
       LIMIT $${filterArgs.length + 1} OFFSET $${filterArgs.length + 2}`,
      [...filterArgs, pageSize, offset],
    );
    return {
      items: res.rows.map((r) => ({
        id: r.id,
        giveawayId: r.giveaway_id,
        giveawayTitle: r.giveaway_title,
        status: r.status,
        round: r.round,
        label: r.label,
        expiresAt: r.expires_at.toISOString(),
      })),
      page,
      pageSize,
      hasMore: offset + res.rows.length < total,
      total,
    };
  }

  // entered（含已参与 + 仅待审意图，支持按参与状态筛选）
  const validEntryState = rawState && ENTRY_STATE_SET.has(rawState) ? rawState : undefined;
  const baseCte = `
    WITH base AS (
      SELECT
        g."id"::text AS giveaway_id,
        g."id" AS giveaway_num_id,
        g."title",
        g."state" AS giveaway_state,
        g."entry_mode",
        g."topic_id"::text,
        g."closes_at",
        ge."ticket",
        ge."state" AS entry_state,
        ge."reason",
        c."floor"::text,
        EXISTS (
          SELECT 1 FROM "entry_intents" ei
          WHERE ei."giveaway_id" = g."id" AND ei."user_id" = $1 AND ei."status" = 'pending'
        ) AS has_pending
      FROM "giveaways" g
      LEFT JOIN "giveaway_entries" ge ON ge."giveaway_id" = g."id" AND ge."user_id" = $1
      LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
      WHERE ge."id" IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM "entry_intents" ei
           WHERE ei."giveaway_id" = g."id" AND ei."user_id" = $1 AND ei."status" = 'pending'
         )
    ),
    classified AS (
      SELECT
        *,
        CASE
          WHEN entry_state IS NOT NULL AND entry_state <> 'withdrawn' THEN entry_state
          WHEN has_pending THEN 'pending'
          ELSE COALESCE(entry_state, 'none')
        END AS effective_state
      FROM base
    )
  `;
  const filterWhere = validEntryState ? `WHERE effective_state = $2` : "";
  const filterArgs = validEntryState ? [params.actor.id, validEntryState] : [params.actor.id];

  const countRes = await db.query<{ cnt: string }>(
    `${baseCte} SELECT count(*)::text AS cnt FROM classified ${filterWhere}`,
    filterArgs,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const res = await db.query<{
    giveaway_id: string;
    title: string;
    giveaway_state: GiveawayState;
    entry_mode: string;
    topic_id: string | null;
    closes_at: Date;
    ticket: string | null;
    entry_state: string | null;
    effective_state: string;
    reason: string | null;
    floor: string | null;
  }>(
    `${baseCte}
     SELECT
       giveaway_id, title, giveaway_state, entry_mode, topic_id,
       closes_at, ticket, entry_state, effective_state, reason, floor
     FROM classified
     ${filterWhere}
     ORDER BY closes_at DESC, giveaway_num_id DESC
     LIMIT $${filterArgs.length + 1} OFFSET $${filterArgs.length + 2}`,
    [...filterArgs, pageSize, offset],
  );

  return {
    items: res.rows.map((r) => {
      const floorNum = r.floor ? Number(r.floor) : undefined;
      const sourceUrl = floorNum && r.topic_id ? buildFloorLocation(r.topic_id, floorNum) : undefined;
      return {
        giveawayId: r.giveaway_id,
        title: r.title,
        giveawayState: r.giveaway_state,
        entryMode: r.entry_mode,
        topicId: r.topic_id,
        closesAt: r.closes_at.toISOString(),
        state: r.effective_state,
        ticket: r.entry_state && r.entry_state !== "withdrawn" ? r.ticket : null,
        sourceFloor: floorNum ?? null,
        sourceUrl: sourceUrl ?? null,
        reason: r.reason,
      };
    }),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 公开开奖结果投影（docs/22）：
 * - 默认 masked 不泄漏楼号、原楼链接或未脱敏票号
 * - public_floor 仅当父主题与原楼均公开且作者未注销时返回楼号与跳转链接
 */
export async function listPublicGiveawayResults(giveawayId: string) {
  const db = getAppPool();
  const gaRes = await db.query<{
    id: string;
    topic_id: string | null;
    topic_status: string | null;
    result_visibility: "masked" | "public_floor";
  }>(
    `SELECT g."id"::text, g."topic_id"::text, t."status" AS topic_status, g."result_visibility"
     FROM "giveaways" g
     LEFT JOIN "topics" t ON t."id" = g."topic_id"
     WHERE g."id" = $1`,
    [giveawayId],
  );
  const ga = gaRes.rows[0];
  if (!ga) return [];

  const allowFloor = ga.result_visibility === "public_floor" && (!ga.topic_id || ga.topic_status === "published");

  const res = await db.query<{
    ticket: string;
    display_name: string;
    user_status: string;
    label: string;
    round: number;
    status: string;
    floor: string | null;
    comment_status: string | null;
    committed_at: Date | null;
  }>(
    `SELECT
       ge."ticket",
       u."display_name",
       u."status" AS user_status,
       pu."label",
       a."round",
       a."status",
       c."floor"::text,
       c."status" AS comment_status,
       d."committed_at"
     FROM "awards" a
     INNER JOIN "giveaway_entries" ge ON ge."id" = a."entry_id"
     INNER JOIN "users" u ON u."id" = ge."user_id"
     INNER JOIN "prize_units" pu ON pu."id" = a."unit_id"
     LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
     LEFT JOIN "draws" d ON d."giveaway_id" = a."giveaway_id"
     WHERE a."giveaway_id" = $1
     ORDER BY pu."ordinal" ASC, a."round" ASC`,
    [giveawayId],
  );

  return res.rows.map((r) => {
    const canShowFloor =
      allowFloor &&
      r.floor !== null &&
      r.comment_status === "published" &&
      r.user_status !== "erased" &&
      r.user_status !== "closing" &&
      Boolean(ga.topic_id);
    const floorNum = canShowFloor ? Number(r.floor) : undefined;
    return {
      maskedTicket: maskTicket(r.ticket),
      maskedName: r.user_status === "erased" ? "已注销" : maskDisplayName(r.display_name),
      label: r.label,
      round: r.round,
      status: r.status,
      ...(floorNum ? { floor: floorNum, sourceUrl: buildFloorLocation(ga.topic_id!, floorNum) } : {}),
      ...(r.committed_at ? { drawnAt: r.committed_at.toISOString() } : {}),
    };
  });
}
