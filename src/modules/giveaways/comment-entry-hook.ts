import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { AppError } from "@/lib/http/errors";
import type { EntryPolicy } from "@/contracts/giveaways";
import type { JoinByReply, ParticipationDto } from "@/contracts/roles";
import { buildFloorLocation } from "@/modules/community/comments";
import {
  evaluateCommentAgainstPolicy,
  type EntryPolicyEvaluationResult,
} from "./entry-policy";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { assertGiveawaysFeatureEnabled, parseRulesSnapshot } from "./service";
import {
  assertParticipantEligible,
  generateTicketCode,
  type LockedGiveawayForEntry,
} from "./participation";

export interface PreparedCommentGiveawayContext {
  giveaway: LockedGiveawayForEntry;
  entryPolicy: EntryPolicy;
  evaluation: EntryPolicyEvaluationResult;
  /** 仅当开放期 + 指定主题 + 精确口令 + 主动参抽时为 true（R020） */
  isActivityPhrase: boolean;
  dbNow: Date;
}

/**
 * 事务钩子 Step 1（调用方必须已锁主题行 FOR UPDATE）：
 * 严格遵循锁序：主题（调用方已锁） → 活动 → 用户。
 *
 * - 未传 participation 时返回 null（普通评论不入池，R014）。
 * - button 模式返回 409 ENTRY_METHOD_MISMATCH（R016）。
 * - 不合规返回 422 REPLY_TOO_SHORT / PHRASE_MISMATCH / KEYWORD_MISSING（R017）。
 * - 满员且该用户尚未有效报名返回 409 ENTRY_FULL。
 */
export async function prepareCommentGiveawayEntry(
  client: PoolClient,
  params: {
    topicId: string;
    topicAuthorId: string;
    actorId: string;
    bodyMd: string;
    participation?: JoinByReply;
    now?: Date;
  },
): Promise<PreparedCommentGiveawayContext | null> {
  if (!params.participation) {
    return null;
  }

  const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  // 强制校验抽奖功能开关（默认关闭 / 灾备对账冻结保护）
  await assertGiveawaysFeatureEnabled(client, {
    actionLabel: "评论参与报名",
  });

  // 锁活动行（主题已由调用方锁定）
  const gaRes = await client.query<LockedGiveawayForEntry>(
    `SELECT
       "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text,
       "official", "entry_mode", "allow_op", "result_visibility",
       "state", "starts_at", "closes_at", "max_entries",
       "rules_revision"::text, "rules_snapshot"
     FROM "giveaways"
     WHERE "id" = $1
     FOR UPDATE`,
    [params.participation.giveawayId],
  );
  const gaRow = gaRes.rows[0];
  if (!gaRow) {
    throw new AppError("NOT_FOUND", { message: "关联的抽奖活动不存在" });
  }
  const ga: LockedGiveawayForEntry = {
    ...gaRow,
    topic_author_id: params.topicAuthorId,
  };

  if (ga.topic_id !== params.topicId) {
    throw new AppError("TOPIC_ACTIVITY_CONFLICT", {
      message: "该抽奖活动未绑定当前主题",
    });
  }

  if (ga.entry_mode === "button") {
    throw new AppError("ENTRY_METHOD_MISMATCH", {
      message: "当前活动仅支持按钮报名，不支持评论同步报名",
    });
  }

  if (
    ga.state !== "open" ||
    dbNow.getTime() < ga.starts_at.getTime() ||
    dbNow.getTime() >= ga.closes_at.getTime()
  ) {
    throw new AppError("ENTRY_CLOSED", {
      message: "当前活动未开放或已截止报名（可取消勾选后仅发表普通回复）",
      details: { state: ga.state },
    });
  }

  const currentRevision = Number(ga.rules_revision);
  if (params.participation.rulesRevision !== currentRevision) {
    throw new AppError("RULES_CHANGED", {
      message: "活动规则版本已变更，请刷新核对最新规则后重新提交",
      details: { currentRevision, submittedRevision: params.participation.rulesRevision },
    });
  }

  // 锁用户并核资格（锁序：主题 → 活动 → 用户）
  await assertParticipantEligible(client, ga, params.actorId, dbNow);

  const snap = parseRulesSnapshot(ga.rules_snapshot);
  const entryPolicy: EntryPolicy =
    snap?.entryPolicy ?? {
      mode: "comment",
      minChars: 5,
      allowOp: ga.allow_op,
      resultVisibility: ga.result_visibility,
    };

  // AST 自然文本判定（R012–R013, R017）
  const evaluation = evaluateCommentAgainstPolicy(params.bodyMd, entryPolicy);
  if (!evaluation.ok) {
    const code = evaluation.code ?? "VALIDATION_ERROR";
    throw new AppError(code, {
      message: evaluation.reason ?? "回复内容不符合活动参与条件",
      details: {
        naturalTextLength: evaluation.effectiveLength,
        ...(evaluation.missingKeywords ? { missingKeywords: evaluation.missingKeywords } : {}),
        hint: "已保留草稿，可修改后重试或取消勾选仅发表回复",
      },
    });
  }

  // 若用户尚未持有有效报名，检查名额上限
  const existingRes = await client.query<{ id: string; state: string; eligible: boolean }>(
    `SELECT "id"::text, "state", "eligible"
     FROM "giveaway_entries"
     WHERE "giveaway_id" = $1 AND "user_id" = $2`,
    [ga.id, params.actorId],
  );
  const existing = existingRes.rows[0];
  if (!existing || existing.state !== "entered" || !existing.eligible) {
    const countRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "state" = 'entered' AND "eligible" = true`,
      [ga.id],
    );
    if (Number(countRes.rows[0]?.cnt ?? 0) >= ga.max_entries) {
      throw new AppError("ENTRY_FULL", {
        message: "活动参与名额已满（可取消勾选后仅发表回复）",
      });
    }
  }

  // 纯口令治理豁免与奖励隔离标志（R020）：仅开放期+指定主题+精确口令+主动参抽
  const isActivityPhrase = entryPolicy.mode === "phrase" && evaluation.isExactPhrase;

  return {
    giveaway: ga,
    entryPolicy,
    evaluation,
    isActivityPhrase,
    dbNow,
  };
}

/**
 * 事务钩子 Step 2（紧跟评论 INSERT 之后、同一事务内调用）：
 * 严格遵循锁序：评论/意图 → 报名。
 *
 * - pending_review：仅建 entry_intents(status='pending')，无楼号无票号（R019）。
 * - published：建 entry_intents(status='accepted')；同用户 20 并发有效回复仅 1 票 1 个有效来源（R018）。
 */
export async function finalizeCommentGiveawayEntry(
  client: PoolClient,
  params: {
    context: PreparedCommentGiveawayContext;
    actorId: string;
    commentId: string;
    commentVersion: number;
    commentStatus: "published" | "pending_review";
    assignedFloor?: number;
  },
): Promise<ParticipationDto> {
  const { giveaway: ga, dbNow } = params.context;
  const rulesRevision = Number(ga.rules_revision);

  if (params.commentStatus === "pending_review") {
    await client.query(
      `INSERT INTO "entry_intents"
         ("giveaway_id", "comment_id", "user_id", "rules_revision", "status",
          "accepted_at", "eligible_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, 'pending', $5, NULL, $5, $5)
       ON CONFLICT ("giveaway_id", "comment_id") DO NOTHING`,
      [ga.id, params.commentId, params.actorId, String(rulesRevision), dbNow],
    );
    return {
      state: "pending",
      reason: "评论待审，暂未报名，审核通过且在有效期内将自动入池",
      canReenter: false,
    };
  }

  // 公开态：写已接受意图
  await client.query(
    `INSERT INTO "entry_intents"
       ("giveaway_id", "comment_id", "user_id", "rules_revision", "status",
        "accepted_at", "eligible_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, 'accepted', $5, $5, $5, $5)
     ON CONFLICT ("giveaway_id", "comment_id") DO NOTHING`,
    [ga.id, params.commentId, params.actorId, String(rulesRevision), dbNow],
  );

  // 锁既有报名记录，确保 20 并发仅 1 票 1 个有效来源（R018）
  const existingRes = await client.query<{
    id: string;
    ticket: string;
    state: string;
    eligible: boolean;
    source_comment_id: string | null;
    source_floor: string | null;
  }>(
    `SELECT
       ge."id"::text, ge."ticket", ge."state", ge."eligible",
       ge."source_comment_id"::text, c."floor"::text AS source_floor
     FROM "giveaway_entries" ge
     LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
     WHERE ge."giveaway_id" = $1 AND ge."user_id" = $2
     FOR UPDATE OF ge`,
    [ga.id, params.actorId],
  );
  const existing = existingRes.rows[0];

  if (existing && existing.state === "entered" && existing.eligible) {
    const existingFloor = existing.source_floor ? Number(existing.source_floor) : params.assignedFloor;
    const sourceUrl = existingFloor && ga.topic_id ? buildFloorLocation(ga.topic_id, existingFloor) : undefined;
    return {
      state: "entered",
      ticket: existing.ticket,
      ...(existingFloor ? { sourceFloor: existingFloor } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      reason: existingFloor
        ? `已通过第 ${existingFloor} 楼参与，再回复不会增加机会`
        : "已参与活动，再回复不会增加机会",
      canReenter: false,
    };
  }

  let ticket: string;
  if (existing) {
    // 重新激活已退出或已失效的同一行记录
    ticket = existing.ticket;
    await client.query(
      `UPDATE "giveaway_entries"
       SET "source_comment_id" = $2,
           "source_version" = $3,
           "rules_revision" = $4,
           "accepted_at" = $5,
           "entered_at" = $5,
           "state" = 'entered',
           "eligible" = true,
           "reason" = NULL,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [existing.id, params.commentId, String(params.commentVersion), String(rulesRevision), dbNow],
    );
  } else {
    ticket = generateTicketCode();
    await client.query(
      `INSERT INTO "giveaway_entries"
         ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
          "entered_at", "rules_revision", "accepted_at", "state", "eligible",
          "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $6, 'entered', true, $6, $6)`,
      [
        ga.id,
        params.actorId,
        ticket,
        params.commentId,
        String(params.commentVersion),
        dbNow,
        String(rulesRevision),
      ],
    );
  }

  await client.query(
    `INSERT INTO "entry_events"
       ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
     VALUES ($1, $2, $3, $4, $5, 'entered', 'comment_entry', $6)`,
    [
      ga.id,
      params.actorId,
      params.commentId,
      String(params.commentVersion),
      `comment_enter:${ga.id}:${params.commentId}:v${params.commentVersion}`,
      dbNow,
    ],
  );

  await client.query(
    `INSERT INTO "outbox"
       ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
     VALUES ($1, 'giveaway.entered', $2, 1, $3::jsonb, 'pending', 0, $4)`,
    [
      `giveaway.entered:${ga.id}:${params.actorId}:c${params.commentId}`,
      ga.id,
      JSON.stringify({ giveawayId: ga.id, userId: params.actorId, commentId: params.commentId, mode: ga.entry_mode }),
      dbNow,
    ],
  );

  const sourceUrl = params.assignedFloor && ga.topic_id
    ? buildFloorLocation(ga.topic_id, params.assignedFloor)
    : undefined;

  return {
    state: "entered",
    ticket,
    ...(params.assignedFloor ? { sourceFloor: params.assignedFloor } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    canReenter: false,
  };
}

/**
 * 事务钩子 Step 3（待审评论审核通过并分配楼号时调用）：
 * 严格遵循锁序：主题 → 活动 → 用户 → 意图 → 报名。
 *
 * - 若意图已被用户撤回（status='withdrawn'），绝不入池（R021）。
 * - 若已过截止时间、活动非 open、名额已满或不再合规：正常发帖但未报名，并写通知说明原因（R019）。
 * - 否则按首次公开顺序入池或复用已有票号。
 */
export async function settlePendingCommentEntryOnPublish(
  client: PoolClient,
  params: {
    topicId: string;
    commentId: string;
    commentVersion: number;
    commentAuthorId: string;
    bodyMd: string;
    assignedFloor: number;
    now?: Date;
  },
): Promise<{ settled: boolean; state: "none" | "withdrawn" | "expired" | "entered" | "already_entered" | "rejected"; reason?: string }> {
  const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  // 先查找此评论是否有对应意图
  const preIntentRes = await client.query<{
    id: string;
    giveaway_id: string;
    status: string;
    rules_revision: string;
  }>(
    `SELECT "id"::text, "giveaway_id"::text, "status", "rules_revision"::text
     FROM "entry_intents"
     WHERE "comment_id" = $1
     ORDER BY "id" DESC
     LIMIT 1`,
    [params.commentId],
  );
  const preIntent = preIntentRes.rows[0];
  if (!preIntent) {
    return { settled: false, state: "none" };
  }

  // 严格锁序：主题 → 活动 → 用户 → 意图 → 报名
  const topicRes = await client.query<{ author_id: string }>(
    `SELECT "author_id"::text FROM "topics" WHERE "id" = $1 FOR UPDATE`,
    [params.topicId],
  );
  const topicAuthorId = topicRes.rows[0]?.author_id ?? null;

  const gaRes = await client.query<LockedGiveawayForEntry>(
    `SELECT
       "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text,
       "official", "entry_mode", "allow_op", "result_visibility",
       "state", "starts_at", "closes_at", "max_entries",
       "rules_revision"::text, "rules_snapshot"
     FROM "giveaways"
     WHERE "id" = $1
     FOR UPDATE`,
    [preIntent.giveaway_id],
  );
  const gaRow = gaRes.rows[0];
  if (!gaRow) {
    return { settled: false, state: "none" };
  }
  const ga: LockedGiveawayForEntry = { ...gaRow, topic_author_id: topicAuthorId };

  await client.query(`SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE`, [params.commentAuthorId]);

  const intentRes = await client.query<{ id: string; status: string; rules_revision: string }>(
    `SELECT "id"::text, "status", "rules_revision"::text
     FROM "entry_intents"
     WHERE "id" = $1
     FOR UPDATE`,
    [preIntent.id],
  );
  const intent = intentRes.rows[0]!;

  // 已被用户撤回：即使通过审核也不入池（R021）
  if (intent.status === "withdrawn") {
    return { settled: true, state: "withdrawn", reason: "用户已撤回参抽意图" };
  }
  if (intent.status !== "pending") {
    return { settled: false, state: "none" };
  }

  const notifyNotEntered = async (reason: string, finalStatus: "expired" | "rejected") => {
    await client.query(
      `UPDATE "entry_intents"
       SET "status" = $2, "reason" = $3, "version" = "version" + 1, "updated_at" = $4
       WHERE "id" = $1`,
      [intent.id, finalStatus, reason, dbNow],
    );
    await client.query(
      `INSERT INTO "notifications"
         ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
       VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
       ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
      [
        params.commentAuthorId,
        `giveaway.intent_failed:${intent.id}`,
        JSON.stringify({
          title: "评论已公开，但未完成活动报名",
          excerpt: reason,
          link: `/giveaways/${ga.id}`,
          topicId: params.topicId,
          commentId: params.commentId,
          floor: params.assignedFloor,
        }),
        dbNow,
      ],
    );
    await enqueueDomainMailJob({
      client,
      userId: params.commentAuthorId,
      template: "entry_status",
      eventKey: `mail:entry_status:failed:${intent.id}`,
    });
  };

  // 尚未开始、已过截止或活动未开放：评论正常发布但未报名 + 写通知（R019）
  if (
    ga.state !== "open" ||
    dbNow.getTime() < ga.starts_at.getTime() ||
    dbNow.getTime() >= ga.closes_at.getTime()
  ) {
    const reason =
      dbNow.getTime() < ga.starts_at.getTime()
        ? "审核通过时活动尚未开始，评论已正常发布但未进入抽奖池"
        : "审核通过时活动已截止或不再开放，评论已正常发布但未进入抽奖池";
    await notifyNotEntered(reason, "expired");
    return { settled: true, state: "expired", reason };
  }

  // 规则版本一致性复核（docs/22）
  if (Number(intent.rules_revision) !== Number(ga.rules_revision)) {
    const reason = "审核通过时活动规则已变更，评论已正常发布但未进入抽奖池，请重新确认规则后参与";
    await notifyNotEntered(reason, "rejected");
    return { settled: true, state: "rejected", reason };
  }

  // 资格复核
  try {
    await assertParticipantEligible(client, ga, params.commentAuthorId, dbNow);
  } catch (err) {
    const reason = err instanceof AppError ? err.message : "审核通过时不再满足参与资格";
    await notifyNotEntered(reason, "rejected");
    return { settled: true, state: "rejected", reason };
  }

  // 文本复核
  const snap = parseRulesSnapshot(ga.rules_snapshot);
  const entryPolicy: EntryPolicy =
    snap?.entryPolicy ?? {
      mode: "comment",
      minChars: 5,
      allowOp: ga.allow_op,
      resultVisibility: ga.result_visibility,
    };
  const ev = evaluateCommentAgainstPolicy(params.bodyMd, entryPolicy);
  if (!ev.ok) {
    const reason = ev.reason ?? "评论内容不满足活动要求";
    await notifyNotEntered(reason, "rejected");
    return { settled: true, state: "rejected", reason };
  }

  // 检查是否已有有效报名（同用户仅 1 票）
  const existingRes = await client.query<{
    id: string;
    ticket: string;
    state: string;
    eligible: boolean;
  }>(
    `SELECT "id"::text, "ticket", "state", "eligible"
     FROM "giveaway_entries"
     WHERE "giveaway_id" = $1 AND "user_id" = $2
     FOR UPDATE`,
    [ga.id, params.commentAuthorId],
  );
  const existing = existingRes.rows[0];
  if (existing && existing.state === "entered" && existing.eligible) {
    await client.query(
      `UPDATE "entry_intents"
       SET "status" = 'accepted', "eligible_at" = $2, "reason" = 'duplicate_reply_kept_existing', "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1`,
      [intent.id, dbNow],
    );
    return { settled: true, state: "already_entered", reason: "已参与活动，保持原票号" };
  }

  // 校验名额
  const countRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "giveaway_entries"
     WHERE "giveaway_id" = $1 AND "state" = 'entered' AND "eligible" = true`,
    [ga.id],
  );
  if (Number(countRes.rows[0]?.cnt ?? 0) >= ga.max_entries) {
    const reason = "审核通过时活动名额已满，评论已正常发布但未报名";
    await notifyNotEntered(reason, "rejected");
    return { settled: true, state: "rejected", reason };
  }

  // 正式入池
  const rulesRevision = Number(ga.rules_revision);
  await client.query(
    `UPDATE "entry_intents"
     SET "status" = 'accepted', "eligible_at" = $2, "version" = "version" + 1, "updated_at" = $2
     WHERE "id" = $1`,
    [intent.id, dbNow],
  );

  if (existing) {
    await client.query(
      `UPDATE "giveaway_entries"
       SET "source_comment_id" = $2,
           "source_version" = $3,
           "rules_revision" = $4,
           "accepted_at" = $5,
           "entered_at" = $5,
           "state" = 'entered',
           "eligible" = true,
           "reason" = NULL,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [existing.id, params.commentId, String(params.commentVersion), String(rulesRevision), dbNow],
    );
  } else {
    const ticket = generateTicketCode();
    await client.query(
      `INSERT INTO "giveaway_entries"
         ("giveaway_id", "user_id", "ticket", "source_comment_id", "source_version",
          "entered_at", "rules_revision", "accepted_at", "state", "eligible",
          "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $6, 'entered', true, $6, $6)`,
      [
        ga.id,
        params.commentAuthorId,
        ticket,
        params.commentId,
        String(params.commentVersion),
        dbNow,
        String(rulesRevision),
      ],
    );
  }

  await client.query(
    `INSERT INTO "entry_events"
       ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
     VALUES ($1, $2, $3, $4, $5, 'entered', 'pending_comment_published', $6)`,
    [
      ga.id,
      params.commentAuthorId,
      params.commentId,
      String(params.commentVersion),
      `pending_enter:${ga.id}:${params.commentId}:v${params.commentVersion}`,
      dbNow,
    ],
  );

  await client.query(
    `INSERT INTO "notifications"
       ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
     VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
     ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
    [
      params.commentAuthorId,
      `giveaway.intent_accepted:${intent.id}`,
      JSON.stringify({
        title: "评论已通过审核并成功报名",
        excerpt: `已通过第 ${params.assignedFloor} 楼进入抽奖池`,
        link: `/giveaways/${ga.id}`,
        topicId: params.topicId,
        commentId: params.commentId,
        floor: params.assignedFloor,
      }),
      dbNow,
    ],
  );

  return { settled: true, state: "entered" };
}

/**
 * 事务钩子 Step 4（评论被编辑时调用）：
 * - 绝不为旧评论触发首次报名（开放前旧楼编辑为口令不可报名，R015）。
 * - 若该评论是某未冻结活动的有效 source_comment_id 且编辑后不合规，标记 ineligible 并释放名额。
 */
export async function onCommentEditedForGiveaway(
  client: PoolClient,
  params: {
    commentId: string;
    newVersion: number;
    newBodyMd: string;
    now?: Date;
  },
): Promise<{ invalidatedEntries: number }> {
  const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
  const dbNow = params.now ?? clockRes.rows[0]!.db_now;

  const entriesRes = await client.query<{
    entry_id: string;
    giveaway_id: string;
    user_id: string;
    ga_state: string;
    rules_snapshot: unknown;
    allow_op: boolean;
    result_visibility: "masked" | "public_floor";
  }>(
    `SELECT
       ge."id"::text AS entry_id,
       ge."giveaway_id"::text,
       ge."user_id"::text,
       g."state" AS ga_state,
       g."rules_snapshot",
       g."allow_op",
       g."result_visibility"
     FROM "giveaway_entries" ge
     INNER JOIN "giveaways" g ON g."id" = ge."giveaway_id"
     WHERE ge."source_comment_id" = $1
       AND ge."state" = 'entered'
       AND ge."eligible" = true
       AND g."state" IN ('open', 'scheduled', 'paused')
       AND g."closes_at" > $2
     FOR UPDATE OF ge`,
    [params.commentId, dbNow],
  );

  let invalidatedEntries = 0;
  for (const row of entriesRes.rows) {
    const snap = parseRulesSnapshot(row.rules_snapshot);
    const entryPolicy: EntryPolicy =
      snap?.entryPolicy ?? {
        mode: "comment",
        minChars: 5,
        allowOp: row.allow_op,
        resultVisibility: row.result_visibility,
      };
    const ev = evaluateCommentAgainstPolicy(params.newBodyMd, entryPolicy);
    if (!ev.ok) {
      await client.query(
        `UPDATE "giveaway_entries"
         SET "state" = 'ineligible',
             "eligible" = false,
             "source_version" = $2,
             "reason" = $3,
             "version" = "version" + 1,
             "updated_at" = $4
         WHERE "id" = $1`,
        [row.entry_id, String(params.newVersion), ev.reason ?? "编辑后不符合活动规则", dbNow],
      );
      await client.query(
        `INSERT INTO "entry_events"
           ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
         VALUES ($1, $2, $3, $4, $5, 'ineligible', $6, $7)`,
        [
          row.giveaway_id,
          row.user_id,
          params.commentId,
          String(params.newVersion),
          `comment_edit_invalid:${row.giveaway_id}:${params.commentId}:v${params.newVersion}`,
          ev.reason ?? "编辑后不符合活动规则",
          dbNow,
        ],
      );
      await enqueueDomainMailJob({
        client,
        userId: row.user_id,
        template: "entry_status",
        eventKey: `mail:entry_status:invalid:${row.giveaway_id}:${params.commentId}:v${params.newVersion}`,
      });
      invalidatedEntries += 1;
    } else {
      await client.query(
        `UPDATE "giveaway_entries" SET "source_version" = $2, "updated_at" = $3 WHERE "id" = $1`,
        [row.entry_id, String(params.newVersion), dbNow],
      );
    }
  }

  // 显式不会插入任何新 giveaway_entries（R015：旧楼编辑绝不可触发首次报名）
  return { invalidatedEntries };
}

/**
 * 辅助函数：确保纯口令评论不会误写错误标志（供测试与后续集成使用）。
 */
export function buildCommentActivityPhraseFlag(ctx: PreparedCommentGiveawayContext | null): boolean {
  return Boolean(ctx?.isActivityPhrase);
}

export function createIntentEventKey(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}
