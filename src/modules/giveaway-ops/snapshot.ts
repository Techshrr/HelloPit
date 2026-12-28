import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import { assertAuthorized, type AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";

export interface CutoffSnapshotResult {
  snapshotId: string;
  revision: number;
  cutoffAt: string;
  status: "active" | "frozen" | "paused_for_review";
  candidateCount: number;
  pendingReviewCount: number;
  openCaseCount: number;
  pausedForReview: boolean;
  reasons: string[];
}

interface EntryEventRow {
  giveaway_id: string;
  user_id: string;
  comment_id: string | null;
  comment_version: string | null;
  state: string;
  reason: string | null;
  occurred_at: Date;
  id: string;
}

/**
 * 检查某场活动在冻结/开奖前是否存在阻断性的未决争议、临时折叠或待审修订（R031）。
 */
export async function detectGiveawayReviewBlockers(
  client: DbQueryable,
  giveawayId: string,
  topicId: string | null,
  cutoffAt: Date,
): Promise<{
  openCaseCount: number;
  collapsedEntryIds: string[];
  pendingRevisionEntryIds: string[];
  topicBlocked: boolean;
  reasons: string[];
}> {
  const reasons: string[] = [];

  // 1. 若关联主题已被隐藏/锁定/移除，须挂起复核暂停开奖（docs/22）
  let topicBlocked = false;
  if (topicId) {
    const tRes = await client.query<{ status: string; locked: boolean }>(
      `SELECT "status", "locked" FROM "topics" WHERE "id" = $1`,
      [topicId],
    );
    const t = tRes.rows[0];
    if (!t || t.status !== "published" || t.locked) {
      topicBlocked = true;
      reasons.push("关联主题已被隐藏、锁定或移除，已暂停开奖待人工复核");
    }
  }

  // 2. 未决争议案件（活动本身或任一报名条目）
  const caseRes = await client.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "cases" c
     WHERE c."kind" IN ('giveaway', 'giveaway_entry')
       AND c."status" IN ('open', 'claimed', 'appealed')
       AND (
         (c."kind" = 'giveaway' AND c."resource_id" = $1)
         OR (
           c."kind" = 'giveaway_entry'
           AND c."resource_id" IN (
             SELECT ge."id" FROM "giveaway_entries" ge WHERE ge."giveaway_id" = $1
           )
         )
       )`,
    [giveawayId],
  );
  const openCaseCount = Number(caseRes.rows[0]?.cnt ?? 0);
  if (openCaseCount > 0) {
    reasons.push(`存在 ${openCaseCount} 起未决争议或资格复核案件`);
  }

  // 3. 截止时有效参与记录若来源评论处于临时折叠状态，标复核暂停开奖（R031）
  const collapsedRes = await client.query<{ entry_id: string }>(
    `SELECT ge."id"::text AS entry_id
     FROM "giveaway_entries" ge
     INNER JOIN "comments" c ON c."id" = ge."source_comment_id"
     WHERE ge."giveaway_id" = $1
       AND ge."state" IN ('entered', 'review', 'frozen')
       AND c."collapsed" = true
       AND c."status" = 'published'`,
    [giveawayId],
  );
  const collapsedEntryIds = collapsedRes.rows.map((r) => r.entry_id);
  if (collapsedEntryIds.length > 0) {
    reasons.push(`有 ${collapsedEntryIds.length} 条参与回复处于临时折叠待复核状态`);
  }

  // 4. 截止时来源评论存在待审修订（pending_review），不得直接取消资格，仅标复核并暂停开奖（R031）
  const pendingRevRes = await client.query<{ entry_id: string }>(
    `SELECT DISTINCT ge."id"::text AS entry_id
     FROM "giveaway_entries" ge
     INNER JOIN "revisions" r ON r."comment_id" = ge."source_comment_id"
     WHERE ge."giveaway_id" = $1
       AND ge."state" IN ('entered', 'review', 'frozen')
       AND r."status" = 'pending_review'
       AND r."created_at" <= $2`,
    [giveawayId, cutoffAt],
  );
  const pendingRevisionEntryIds = pendingRevRes.rows.map((r) => r.entry_id);
  if (pendingRevisionEntryIds.length > 0) {
    reasons.push(`有 ${pendingRevisionEntryIds.length} 条参与回复存在待审修订`);
  }

  return {
    openCaseCount,
    collapsedEntryIds,
    pendingRevisionEntryIds,
    topicBlocked,
    reasons,
  };
}

/**
 * 截止冻结并生成不可变资格快照（M5-17，R029 / R030 / R031）：
 * - 按 cutoff_at = closes_at 重建每个用户的截止时刻已提交状态（即使 worker 延迟）
 * - 截止前撤回/删评/编辑失效者排除且不自动选旧楼替补（R029）
 * - 截止后撤回/修改但 worker 延迟时，按 occurred_at <= cutoff_at 保留截止时资格（R030）
 * - 若存在临时折叠、待审修订或未决案件，标记 review 并暂停开奖（R031）
 * - 每场至多保留一个 status = 'active' 的快照版本
 */
export async function createOrRebuildCutoffSnapshot(params: {
  giveawayId: string;
  requestId?: string;
  now?: Date;
}): Promise<CutoffSnapshotResult> {
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 预读 topic_id 遵循 主题 → 活动 锁序
    const metaRes = await client.query<{ topic_id: string | null }>(
      `SELECT "topic_id"::text FROM "giveaways" WHERE "id" = $1`,
      [params.giveawayId],
    );
    if (!metaRes.rows[0]) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }
    if (metaRes.rows[0].topic_id) {
      await client.query(`SELECT "id" FROM "topics" WHERE "id" = $1 FOR UPDATE`, [
        metaRes.rows[0].topic_id,
      ]);
    }

    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      reviewer_id: string | null;
      topic_id: string | null;
      entry_mode: string;
      state: string;
      closes_at: Date;
    }>(
      `SELECT "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text,
              "entry_mode", "state", "closes_at"
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0]!;

    // 已开奖绝不重建或覆盖快照
    const drawRes = await client.query<{ snapshot_id: string; state: string }>(
      `SELECT "snapshot_id"::text, "state" FROM "draws" WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    if (drawRes.rows[0] && ["committed", "insufficient"].includes(drawRes.rows[0].state)) {
      const existingSnap = await client.query<{
        id: string;
        revision: string;
        cutoff_at: Date;
        candidate_count: string;
      }>(
        `SELECT gs."id"::text, gs."revision"::text, gs."cutoff_at",
                (SELECT count(*)::text FROM "giveaway_candidates" gc WHERE gc."snapshot_id" = gs."id") AS candidate_count
         FROM "giveaway_snapshots" gs
         WHERE gs."id" = $1`,
        [drawRes.rows[0].snapshot_id],
      );
      const s = existingSnap.rows[0]!;
      await client.query("COMMIT");
      return {
        snapshotId: s.id,
        revision: Number(s.revision),
        cutoffAt: s.cutoff_at.toISOString(),
        status: "frozen",
        candidateCount: Number(s.candidate_count),
        pendingReviewCount: 0,
        openCaseCount: 0,
        pausedForReview: false,
        reasons: ["开奖已提交，沿用已锁定快照"],
      };
    }

    const cutoffAt = ga.closes_at;
    if (dbNow.getTime() < cutoffAt.getTime()) {
      throw new AppError("ENTRY_CLOSED", {
        message: "活动尚未到达截止时间，不能提前冻结快照",
      });
    }

    // 锁该活动全部报名记录
    const entriesRes = await client.query<{
      id: string;
      user_id: string;
      source_comment_id: string | null;
      source_version: string | null;
      state: string;
      eligible: boolean;
      accepted_at: Date;
      user_status: string;
    }>(
      `SELECT
         ge."id"::text, ge."user_id"::text,
         ge."source_comment_id"::text, ge."source_version"::text,
         ge."state", ge."eligible", ge."accepted_at",
         u."status" AS user_status
       FROM "giveaway_entries" ge
       INNER JOIN "users" u ON u."id" = ge."user_id"
       WHERE ge."giveaway_id" = $1
       ORDER BY ge."id" ASC
       FOR UPDATE OF ge`,
      [ga.id],
    );

    // 按 occurred_at <= cutoff_at 读取全部已提交报名资格事件，按时间与 id 顺序还原（R030）
    const eventsRes = await client.query<EntryEventRow>(
      `SELECT
         "id"::text, "giveaway_id"::text, "user_id"::text,
         "comment_id"::text, "comment_version"::text,
         "state", "reason", "occurred_at"
       FROM "entry_events"
       WHERE "giveaway_id" = $1
         AND "occurred_at" <= $2
       ORDER BY "occurred_at" ASC, "id" ASC`,
      [ga.id, cutoffAt],
    );
    const lastEventByUser = new Map<string, EntryEventRow>();
    const lastEnteredEventByUser = new Map<string, EntryEventRow>();
    for (const ev of eventsRes.rows) {
      lastEventByUser.set(ev.user_id, ev);
      if (ev.state === "entered") {
        lastEnteredEventByUser.set(ev.user_id, ev);
      }
    }

    // 查是否存在阻断复核项（R031）
    const blockers = await detectGiveawayReviewBlockers(client, ga.id, ga.topic_id, cutoffAt);
    const reviewEntrySet = new Set([
      ...blockers.collapsedEntryIds,
      ...blockers.pendingRevisionEntryIds,
    ]);

    // 将存在临时折叠/待审修订的条目仅标 review（绝不直接取消资格）
    if (reviewEntrySet.size > 0) {
      await client.query(
        `UPDATE "giveaway_entries"
         SET "state" = 'review', "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = ANY($1::bigint[])
           AND "state" = 'entered'`,
        [[...reviewEntrySet], dbNow],
      );
    }

    // 筛选截止时刻有效候选集合
    const candidates: Array<{
      entryId: string;
      commentId: string | null;
      commentVersion: string | null;
      floor: string | null;
    }> = [];

    // 预查评论楼号
    const commentIdsToFetch = new Set<string>();
    for (const entry of entriesRes.rows) {
      if (entry.source_comment_id) commentIdsToFetch.add(entry.source_comment_id);
      const lastEv = lastEventByUser.get(entry.user_id);
      if (lastEv?.comment_id) commentIdsToFetch.add(lastEv.comment_id);
      const lastEnteredEv = lastEnteredEventByUser.get(entry.user_id);
      if (lastEnteredEv?.comment_id) commentIdsToFetch.add(lastEnteredEv.comment_id);
    }

    const commentFloorMap = new Map<string, string | null>();
    if (commentIdsToFetch.size > 0) {
      const cfRes = await client.query<{ id: string; floor: string | null }>(
        `SELECT "id"::text, "floor"::text FROM "comments" WHERE "id" = ANY($1::bigint[])`,
        [[...commentIdsToFetch]],
      );
      for (const row of cfRes.rows) {
        commentFloorMap.set(row.id, row.floor);
      }
    }

    // 查当前生效封禁限制
    const bannedUserRes = await client.query<{ user_id: string }>(
      `SELECT DISTINCT "user_id"::text
       FROM "restrictions"
       WHERE "revoked_at" IS NULL
         AND "kind" IN ('ban', 'giveaway_ban')
         AND "starts_at" <= $1
         AND ("ends_at" IS NULL OR "ends_at" > $1)`,
      [cutoffAt],
    );
    const bannedUserSet = new Set(bannedUserRes.rows.map((r) => r.user_id));

    for (const entry of entriesRes.rows) {
      // 主办人与审核人始终排除
      if (entry.user_id === ga.owner_id || (ga.reviewer_id && entry.user_id === ga.reviewer_id)) {
        continue;
      }
      // 注销或封禁用户排除
      if (
        entry.user_status === "banned" ||
        entry.user_status === "closing" ||
        entry.user_status === "erased" ||
        bannedUserSet.has(entry.user_id)
      ) {
        continue;
      }

      const lastEv = lastEventByUser.get(entry.user_id);
      let isEligibleAtCutoff = false;
      let commentId: string | null = null;
      let commentVersion: string | null = null;

      if (lastEv) {
        // 严格按截止时刻最后一次已提交事件还原（R029 / R030）
        // - 若截止前已撤回/失效（lastEv.state IN ('withdrawn','ineligible','excluded')），不入候选
        // - 若截止时刻为 entered / reinstated / review，保留资格（即便截止后才撤回且 worker 延迟，R030）
        if (lastEv.state === "entered" || lastEv.state === "reinstated" || lastEv.state === "review") {
          isEligibleAtCutoff = true;
          const fallbackEntered = lastEnteredEventByUser.get(entry.user_id);
          commentId = lastEv.comment_id ?? fallbackEntered?.comment_id ?? entry.source_comment_id;
          commentVersion = lastEv.comment_version ?? fallbackEntered?.comment_version ?? entry.source_version;
        }
      } else {
        // 兜底：若无事件记录但接受时间 <= cutoff_at 且当前状态有效
        if (
          entry.accepted_at.getTime() <= cutoffAt.getTime() &&
          entry.eligible &&
          ["entered", "review", "frozen"].includes(entry.state)
        ) {
          isEligibleAtCutoff = true;
          commentId = entry.source_comment_id;
          commentVersion = entry.source_version;
        }
      }

      if (!isEligibleAtCutoff) {
        continue;
      }

      const floor = commentId ? (commentFloorMap.get(commentId) ?? null) : null;
      candidates.push({
        entryId: entry.id,
        commentId,
        commentVersion,
        floor,
      });
    }

    // 分配新快照版本
    const revRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(max("revision"), 0)::text AS max_rev
       FROM "giveaway_snapshots"
       WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    const nextRevision = Number(revRes.rows[0]?.max_rev ?? 0) + 1;

    // 将旧 active 快照标记 superseded（保证部分唯一索引 giveaway_snapshots_active_uq）
    await client.query(
      `UPDATE "giveaway_snapshots"
       SET "status" = 'superseded', "updated_at" = $2
       WHERE "giveaway_id" = $1 AND "status" = 'active'`,
      [ga.id, dbNow],
    );

    const pausedForReview =
      blockers.topicBlocked ||
      blockers.openCaseCount > 0 ||
      reviewEntrySet.size > 0;

    const snapReason = pausedForReview
      ? `截止快照挂起复核：${blockers.reasons.join("；")}`
      : "截止冻结自动生成不可变快照";

    const snapInsert = await client.query<{ id: string }>(
      `INSERT INTO "giveaway_snapshots"
         ("giveaway_id", "revision", "cutoff_at", "status", "reason", "created_at", "updated_at")
       VALUES ($1, $2, $3, 'active', $4, $5, $5)
       RETURNING "id"::text`,
      [ga.id, String(nextRevision), cutoffAt, snapReason, dbNow],
    );
    const snapshotId = snapInsert.rows[0]!.id;

    for (const c of candidates) {
      await client.query(
        `INSERT INTO "giveaway_candidates"
           ("snapshot_id", "entry_id", "comment_id", "comment_version", "floor", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [snapshotId, c.entryId, c.commentId, c.commentVersion, c.floor, dbNow],
      );
    }

    // 更新活动状态：有复核阻断转 paused（暂停开奖），否则转 frozen
    const nextGaState = pausedForReview ? "paused" : "frozen";
    await client.query(
      `UPDATE "giveaways"
       SET "state" = $2,
           "reason" = CASE WHEN $3 THEN $4 ELSE "reason" END,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [ga.id, nextGaState, pausedForReview, snapReason, dbNow],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES (NULL, 'giveaway.snapshot.create', $1, $2, $3::jsonb, $4, 'ok')`,
      [
        `giveaway:${ga.id}`,
        snapReason,
        JSON.stringify({
          snapshotId,
          revision: nextRevision,
          cutoffAt: cutoffAt.toISOString(),
          candidateCount: candidates.length,
          pausedForReview,
        }),
        params.requestId ?? `sys_snap_${crypto.randomUUID().slice(0, 12)}`,
      ],
    );

    await client.query("COMMIT");
    return {
      snapshotId,
      revision: nextRevision,
      cutoffAt: cutoffAt.toISOString(),
      status: pausedForReview ? "paused_for_review" : "active",
      candidateCount: candidates.length,
      pendingReviewCount: reviewEntrySet.size,
      openCaseCount: blockers.openCaseCount,
      pausedForReview,
      reasons: blockers.reasons,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 查询某场活动的所有不可变快照版本历史（后台管理可见）。
 */
export async function listGiveawaySnapshots(params: {
  actor: AuthActor;
  giveawayId: string;
  page?: number;
  pageSize?: number;
}) {
  await assertAuthorized(params.actor, "giveaway:review", {});
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "giveaway_snapshots" WHERE "giveaway_id" = $1`,
    [params.giveawayId],
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const res = await db.query<{
    id: string;
    giveaway_id: string;
    revision: string;
    cutoff_at: Date;
    status: string;
    reason: string | null;
    created_at: Date;
    candidate_count: string;
  }>(
    `SELECT
       gs."id"::text,
       gs."giveaway_id"::text,
       gs."revision"::text,
       gs."cutoff_at",
       gs."status",
       gs."reason",
       gs."created_at",
       (SELECT count(*)::text FROM "giveaway_candidates" gc WHERE gc."snapshot_id" = gs."id") AS candidate_count
     FROM "giveaway_snapshots" gs
     WHERE gs."giveaway_id" = $1
     ORDER BY gs."revision" DESC
     LIMIT $2 OFFSET $3`,
    [params.giveawayId, pageSize, offset],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      giveawayId: r.giveaway_id,
      revision: Number(r.revision),
      cutoffAt: r.cutoff_at.toISOString(),
      status: r.status,
      reason: r.reason,
      candidateCount: Number(r.candidate_count),
      createdAt: r.created_at.toISOString(),
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 基于案件的资格复核与新快照版本生成（POST /api/admin/giveaways/[id]/review-entry，docs/23）：
 * - 必须关联未决 caseId（cases.kind = 'giveaway_entry'）
 * - 必须由无利益冲突管理员 + 近期二步执行
 * - 严禁直接修改名单或传入赢家；目标 entryId 仅从案件 resource_id 推导
 * - decision = 'reinstate' | 'exclude' + 书面依据
 * - 生成新快照版本（旧 active -> superseded），写 entry_events、案件裁决与审计
 */
export async function reviewGiveawayEntryByCase(params: {
  actor: AuthActor;
  giveawayId: string;
  caseId: string;
  decision: "reinstate" | "exclude";
  reason: string;
  ifMatchHeader?: string | null;
  requestId: string;
  now?: Date;
}): Promise<{
  id: string;
  version: number;
  status: string;
  snapshotId: string;
  snapshotRevision: number;
  candidateCount: number;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.actor.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "资格复核并变更快照版本须完成近期二步认证",
    });
  }
  const reason = params.reason.trim();
  if (reason.length < 5) {
    throw new AppError("VALIDATION_ERROR", {
      message: "复核书面依据至少 5 个字符",
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const clockRes = await client.query<{ db_now: Date }>(`SELECT now() AS db_now`);
    const dbNow = params.now ?? clockRes.rows[0]!.db_now;

    // 锁活动行
    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      reviewer_id: string | null;
      topic_id: string | null;
      state: string;
      closes_at: Date;
      max_entries: number;
      version: string;
    }>(
      `SELECT "id"::text, "owner_id"::text, "reviewer_id"::text, "topic_id"::text,
              "state", "closes_at", "max_entries", "version"::text
       FROM "giveaways"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.giveawayId],
    );
    const ga = gaRes.rows[0];
    if (!ga) {
      throw new AppError("NOT_FOUND", { message: "活动不存在" });
    }

    // 查是否已提交开奖
    const drawRes = await client.query<{ state: string }>(
      `SELECT "state" FROM "draws" WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    if (drawRes.rows[0] && ["committed", "insufficient"].includes(drawRes.rows[0].state)) {
      throw new AppError("DRAW_ALREADY_COMMITTED", {
        message: "活动已完成开奖，不可修改候选快照或重排结果",
      });
    }

    // 锁案件行（必须为未决 giveaway_entry 案件）
    const caseRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      status: string;
      assignee_id: string | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "status", "assignee_id"::text
       FROM "cases"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.caseId],
    );
    const c = caseRes.rows[0];
    if (!c || c.kind !== "giveaway_entry") {
      throw new AppError("NOT_FOUND", {
        message: "未找到对应的报名资格复核案件",
      });
    }
    if (!["open", "claimed", "appealed"].includes(c.status)) {
      throw new AppError("VERSION_CONFLICT", {
        message: "该复核案件已结案，不可重复裁决",
        details: { caseStatus: c.status },
      });
    }

    // 查案件关联的报名记录（必须属于同一活动）
    const entryRes = await client.query<{
      id: string;
      giveaway_id: string;
      user_id: string;
      source_comment_id: string | null;
      source_version: string | null;
      state: string;
    }>(
      `SELECT "id"::text, "giveaway_id"::text, "user_id"::text,
              "source_comment_id"::text, "source_version"::text, "state"
       FROM "giveaway_entries"
       WHERE "id" = $1 AND "giveaway_id" = $2
       FOR UPDATE`,
      [c.resource_id, ga.id],
    );
    const entry = entryRes.rows[0];
    if (!entry) {
      throw new AppError("NOT_FOUND", {
        message: "案件关联的报名记录不属于当前活动",
      });
    }

    // 查举报人列表与当前管理员是否参抽，严格做利益冲突回避
    const repRes = await client.query<{ reporter_id: string }>(
      `SELECT "reporter_id"::text FROM "reports" WHERE "case_id" = $1`,
      [c.id],
    );
    const reporterIds = repRes.rows.map((r) => r.reporter_id);
    const selfEnteredRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "giveaway_entries"
       WHERE "giveaway_id" = $1 AND "user_id" = $2 AND "state" <> 'withdrawn'
       LIMIT 1`,
      [ga.id, params.actor.id],
    );
    const participantIds = selfEnteredRes.rows[0] ? [params.actor.id] : [];

    try {
      await assertAuthorized(
        params.actor,
        "giveaway:review",
        {
          organizerId: ga.owner_id,
          targetUserId: entry.user_id,
          reporterIds,
          participantIds,
        },
        { client, now: dbNow },
      );
    } catch (err) {
      if (err instanceof AppError && err.code === "RECUSAL_REQUIRED") {
        await client.query(
          `INSERT INTO "audit"
             ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES ($1, 'giveaway.review_entry.recusal', $2, $3, $4::jsonb, $5, 'denied')`,
          [
            params.actor.id,
            `giveaway:${ga.id}`,
            err.message,
            JSON.stringify({ caseId: c.id, entryId: entry.id }),
            params.requestId,
          ],
        );
        await client.query("COMMIT");
      }
      throw err;
    }

    if (params.ifMatchHeader !== undefined && params.ifMatchHeader !== null) {
      assertIfMatch(params.ifMatchHeader, Number(ga.version));
    }

    // 更新报名记录与写入 entry_events
    const nextEntryState = params.decision === "reinstate" ? "entered" : "ineligible";
    const nextEligible = params.decision === "reinstate";
    await client.query(
      `UPDATE "giveaway_entries"
       SET "state" = $2,
           "eligible" = $3,
           "reason" = $4,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [entry.id, nextEntryState, nextEligible, reason, dbNow],
    );

    const eventState = params.decision === "reinstate" ? "reinstated" : "excluded";
    await client.query(
      `INSERT INTO "entry_events"
         ("giveaway_id", "user_id", "comment_id", "comment_version", "event_key", "state", "reason", "occurred_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        ga.id,
        entry.user_id,
        entry.source_comment_id,
        entry.source_version,
        `review_entry:${ga.id}:${c.id}:${params.decision}`,
        eventState,
        reason,
        dbNow,
      ],
    );

    // 结案复核案件
    await client.query(
      `UPDATE "cases"
       SET "status" = 'resolved',
           "assignee_id" = $2,
           "decision" = $3,
           "reason" = $4,
           "decided_at" = $5,
           "version" = "version" + 1,
           "updated_at" = $5
       WHERE "id" = $1`,
      [c.id, params.actor.id, params.decision, reason, dbNow],
    );

    // 基于当前 active 快照（若不存在则按当前有效报名）生成新不可变快照版本
    const activeSnapRes = await client.query<{
      id: string;
      revision: string;
      cutoff_at: Date;
    }>(
      `SELECT "id"::text, "revision"::text, "cutoff_at"
       FROM "giveaway_snapshots"
       WHERE "giveaway_id" = $1 AND "status" = 'active'
       FOR UPDATE`,
      [ga.id],
    );
    const prevSnap = activeSnapRes.rows[0];
    const maxRevRes = await client.query<{ max_rev: string }>(
      `SELECT COALESCE(max("revision"), 0)::text AS max_rev
       FROM "giveaway_snapshots"
       WHERE "giveaway_id" = $1`,
      [ga.id],
    );
    const nextRevision = Number(maxRevRes.rows[0]?.max_rev ?? 0) + 1;
    const cutoffAt = prevSnap?.cutoff_at ?? ga.closes_at;

    let baseCandidates: Array<{
      entryId: string;
      commentId: string | null;
      commentVersion: string | null;
      floor: string | null;
    }> = [];

    if (prevSnap) {
      const candRes = await client.query<{
        entry_id: string;
        comment_id: string | null;
        comment_version: string | null;
        floor: string | null;
      }>(
        `SELECT "entry_id"::text, "comment_id"::text, "comment_version"::text, "floor"::text
         FROM "giveaway_candidates"
         WHERE "snapshot_id" = $1
         ORDER BY "entry_id" ASC`,
        [prevSnap.id],
      );
      baseCandidates = candRes.rows.map((r) => ({
        entryId: r.entry_id,
        commentId: r.comment_id,
        commentVersion: r.comment_version,
        floor: r.floor,
      }));
    } else {
      const curEntriesRes = await client.query<{
        id: string;
        source_comment_id: string | null;
        source_version: string | null;
        floor: string | null;
      }>(
        `SELECT ge."id"::text, ge."source_comment_id"::text, ge."source_version"::text, c."floor"::text
         FROM "giveaway_entries" ge
         LEFT JOIN "comments" c ON c."id" = ge."source_comment_id"
         WHERE ge."giveaway_id" = $1
           AND ge."state" IN ('entered', 'frozen', 'review')
           AND ge."eligible" = true
         ORDER BY ge."id" ASC`,
        [ga.id],
      );
      baseCandidates = curEntriesRes.rows.map((r) => ({
        entryId: r.id,
        commentId: r.source_comment_id,
        commentVersion: r.source_version,
        floor: r.floor,
      }));
    }

    if (params.decision === "exclude") {
      baseCandidates = baseCandidates.filter((cand) => cand.entryId !== entry.id);
    } else {
      // reinstate：仅在未包含时补回，严禁挤掉他人
      if (!baseCandidates.some((cand) => cand.entryId === entry.id)) {
        let floor: string | null = null;
        if (entry.source_comment_id) {
          const flRes = await client.query<{ floor: string | null }>(
            `SELECT "floor"::text FROM "comments" WHERE "id" = $1`,
            [entry.source_comment_id],
          );
          floor = flRes.rows[0]?.floor ?? null;
        }
        baseCandidates.push({
          entryId: entry.id,
          commentId: entry.source_comment_id,
          commentVersion: entry.source_version,
          floor,
        });
      }
    }

    // 固定按 entry_id 递增排序保证快照规范性
    baseCandidates.sort((a, b) => (BigInt(a.entryId) < BigInt(b.entryId) ? -1 : 1));

    // 旧 active -> superseded
    if (prevSnap) {
      await client.query(
        `UPDATE "giveaway_snapshots"
         SET "status" = 'superseded', "updated_at" = $2
         WHERE "id" = $1`,
        [prevSnap.id, dbNow],
      );
    }

    const newSnapRes = await client.query<{ id: string }>(
      `INSERT INTO "giveaway_snapshots"
         ("giveaway_id", "revision", "cutoff_at", "status", "reason", "created_at", "updated_at")
       VALUES ($1, $2, $3, 'active', $4, $5, $5)
       RETURNING "id"::text`,
      [
        ga.id,
        String(nextRevision),
        cutoffAt,
        `基于案件 #${c.id} 复核裁决（${params.decision}）：${reason}`,
        dbNow,
      ],
    );
    const newSnapshotId = newSnapRes.rows[0]!.id;

    for (const cand of baseCandidates) {
      await client.query(
        `INSERT INTO "giveaway_candidates"
           ("snapshot_id", "entry_id", "comment_id", "comment_version", "floor", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $5, $6, $6)`,
        [newSnapshotId, cand.entryId, cand.commentId, cand.commentVersion, cand.floor, dbNow],
      );
    }

    const gaUpd = await client.query<{ version: string }>(
      `UPDATE "giveaways"
       SET "version" = "version" + 1, "updated_at" = $2
       WHERE "id" = $1
       RETURNING "version"::text`,
      [ga.id, dbNow],
    );
    const nextVersion = Number(gaUpd.rows[0]!.version);

    // 站内通知当事人
    await client.query(
      `INSERT INTO "notifications"
         ("recipient_id", "event_key", "kind", "target", "created_at", "updated_at")
       VALUES ($1, $2, 'giveaway', $3::jsonb, $4, $4)
       ON CONFLICT ("recipient_id", "event_key") DO NOTHING`,
      [
        entry.user_id,
        `giveaway.review_entry:${c.id}:${params.decision}`,
        JSON.stringify({
          title: params.decision === "reinstate" ? "抽奖资格复核已恢复" : "抽奖资格复核已剔除",
          excerpt: reason,
          link: `/giveaways/${ga.id}`,
          giveawayId: ga.id,
          caseId: c.id,
        }),
        dbNow,
      ],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'giveaway.review_entry', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id,
        `giveaway:${ga.id}`,
        reason,
        JSON.stringify({
          caseId: c.id,
          entryId: entry.id,
          decision: params.decision,
          previousSnapshotId: prevSnap?.id ?? null,
          newSnapshotId,
          newSnapshotRevision: nextRevision,
          candidateCount: baseCandidates.length,
        }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      id: ga.id,
      version: nextVersion,
      status: params.decision,
      snapshotId: newSnapshotId,
      snapshotRevision: nextRevision,
      candidateCount: baseCandidates.length,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
