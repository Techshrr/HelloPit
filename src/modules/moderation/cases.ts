import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import {
  assertAuthorized,
  authorize,
  detectConflictOfInterest,
  type AuthActor,
  type AuthResource,
} from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import { enqueueDomainMailJob } from "@/modules/notifications/mail-bridge";
import { enqueueNotification } from "@/modules/notifications/service";
import { clearAcceptanceIfMatches } from "@/modules/community/topics";
import {
  applyOutboundJumpMap,
  createOutboundLinks,
  renderMarkdown,
} from "@/modules/community/render";
import { recordTaskEvent } from "@/modules/tasks/service";
import { settlePendingCommentEntryOnPublish } from "@/modules/giveaways/comment-entry-hook";
import {
  applyInviteCoordinationPenalty,
  maybeCreateInviteReviewCase,
} from "./invite-review";
import { getUserSandboxStatus } from "./sandbox";

export const CASE_CLAIM_LEASE_MS = 15 * 60 * 1000; // 15 分钟
export const FOLD_MIN_REPORTS = 3;
export const TRUSTED_REPORTER_REPUTATION = 100;
export const CONFIRMED_SPAM_REP_PENALTY = -5;
export const DEFAULT_MOD_PIN_HOURS = 24;
export const MAX_MOD_PIN_DAYS = 7;
export const MAX_CATEGORY_PINS = 3;

const ACTIVE_GIVEAWAY_STATES = ["submitted", "scheduled", "open", "paused", "frozen"] as const;
const OPEN_CASE_STATUSES = ["open", "claimed", "appealed"] as const;

export type ReportTargetType = "topic" | "comment" | "user" | "giveaway" | "work_version";
export type ReportReason =
  | "spam"
  | "harassment"
  | "sensitive"
  | "copyright"
  | "off_topic"
  | "cheating"
  | "other";

export type CaseStatus = "open" | "claimed" | "appealed" | "resolved" | "dismissed" | "closed";

export interface CaseRow {
  id: string;
  kind: string;
  resourceId: string;
  categoryId: string | null;
  assigneeId: string | null;
  leaseUntil: Date | null;
  status: CaseStatus;
  priority: number;
  decision: string | null;
  reason: string | null;
  decidedAt: Date | null;
  version: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CaseConflictContext {
  targetType: "topic" | "comment" | "user" | "giveaway" | "work_version" | "unknown";
  authorId: string | null;
  reportedUserId: string | null;
  reporterIds: string[];
  originalDeciderId: string | null;
  organizerId: string | null;
  participantIds: string[];
  categoryId: string | null;
  topicId: string | null;
  topicTitle: string | null;
  commentFloor: number | null;
  workId: string | null;
  workVersionLabel: string | null;
  hasActiveGiveaway: boolean;
}

function caseKindForReportTarget(targetType: ReportTargetType): string {
  switch (targetType) {
    case "topic":
      return "report_topic";
    case "comment":
      return "report_comment";
    case "user":
      return "report_user";
    case "giveaway":
      return "report_giveaway";
    case "work_version":
      return "report_work_version";
  }
}

function inferTargetTypeFromCaseKind(kind: string): CaseConflictContext["targetType"] {
  if (kind === "report_topic" || kind === "risk_topic" || kind === "turnstile_topic" || kind === "topic_request") {
    return "topic";
  }
  if (kind === "report_comment" || kind === "risk_comment" || kind === "turnstile_comment") {
    return "comment";
  }
  if (kind === "report_user" || kind === "invite_review") {
    return "user";
  }
  if (kind === "report_giveaway") {
    return "giveaway";
  }
  if (kind === "report_work_version") {
    return "work_version";
  }
  return "unknown";
}

function priorityForReportReason(reason: ReportReason): number {
  if (reason === "sensitive" || reason === "harassment") return 100;
  if (reason === "copyright" || reason === "cheating") return 60;
  if (reason === "spam") return 40;
  return 20;
}

/**
 * 推导案件的完整利益冲突上下文（用于全站强制回避 403 RECUSAL_REQUIRED）：
 * - 作者、被举报人、举报人
 * - 原裁决者（申诉阶段，从 audit 中取最后一次 case.decided 操作者，或案件原 assignee_id）
 * - 抽奖发起人及同场参抽人（R027：处理同场对手评论时参抽版主/管理员必须回避）
 */
export async function resolveCaseConflictContext(
  client: DbQueryable,
  caseRow: Pick<CaseRow, "id" | "kind" | "resourceId" | "categoryId" | "assigneeId" | "decidedAt">,
  options: { includeOriginalDecider?: boolean } = {},
): Promise<CaseConflictContext> {
  const targetType = inferTargetTypeFromCaseKind(caseRow.kind);
  let authorId: string | null = null;
  let reportedUserId: string | null = null;
  let organizerId: string | null = null;
  let categoryId: string | null = caseRow.categoryId;
  let topicId: string | null = null;
  let topicTitle: string | null = null;
  let commentFloor: number | null = null;
  let workId: string | null = null;
  let workVersionLabel: string | null = null;
  let hasActiveGiveaway = false;
  const participantSet = new Set<string>();

  if (targetType === "topic") {
    const tRes = await client.query<{
      id: string;
      author_id: string;
      category_id: string;
      title: string;
    }>(
      `SELECT "id"::text, "author_id"::text, "category_id"::text, "title"
       FROM "topics" WHERE "id" = $1`,
      [caseRow.resourceId],
    );
    const t = tRes.rows[0];
    if (t) {
      topicId = t.id;
      topicTitle = t.title;
      authorId = t.author_id;
      reportedUserId = t.author_id;
      categoryId = categoryId ?? t.category_id;
    }
  } else if (targetType === "comment") {
    const cRes = await client.query<{
      id: string;
      topic_id: string;
      author_id: string;
      floor: string | null;
      category_id: string;
      topic_title: string;
    }>(
      `SELECT c."id"::text, c."topic_id"::text, c."author_id"::text, c."floor"::text,
              t."category_id"::text, t."title" AS topic_title
       FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       WHERE c."id" = $1`,
      [caseRow.resourceId],
    );
    const c = cRes.rows[0];
    if (c) {
      topicId = c.topic_id;
      topicTitle = c.topic_title;
      commentFloor = c.floor ? Number(c.floor) : null;
      authorId = c.author_id;
      reportedUserId = c.author_id;
      categoryId = categoryId ?? c.category_id;
    }
  } else if (targetType === "user") {
    reportedUserId = caseRow.resourceId;
  } else if (targetType === "giveaway") {
    const gRes = await client.query<{
      id: string;
      owner_id: string;
      topic_id: string | null;
    }>(
      `SELECT "id"::text, "owner_id"::text, "topic_id"::text
       FROM "giveaways" WHERE "id" = $1`,
      [caseRow.resourceId],
    );
    const g = gRes.rows[0];
    if (g) {
      organizerId = g.owner_id;
      reportedUserId = g.owner_id;
      topicId = g.topic_id;
      if (g.topic_id) {
        const tRes = await client.query<{ category_id: string; title: string }>(
          `SELECT "category_id"::text, "title" FROM "topics" WHERE "id" = $1`,
          [g.topic_id],
        );
        if (tRes.rows[0]) {
          categoryId = categoryId ?? tRes.rows[0].category_id;
          topicTitle = tRes.rows[0].title;
        }
      }
      const pRes = await client.query<{ user_id: string }>(
        `SELECT DISTINCT "user_id"::text FROM "giveaway_entries"
         WHERE "giveaway_id" = $1 AND "state" IN ('entered', 'pending', 'review', 'frozen', 'won')`,
        [g.id],
      );
      for (const r of pRes.rows) participantSet.add(r.user_id);
    }
  } else if (targetType === "work_version") {
    const wvRes = await client.query<{
      id: string;
      work_id: string;
      label: string;
      topic_id: string;
      author_id: string;
      category_id: string;
      topic_title: string;
    }>(
      `SELECT v."id"::text, v."work_id"::text, v."label",
              w."topic_id"::text,
              t."author_id"::text, t."category_id"::text, t."title" AS topic_title
       FROM "work_versions" v
       INNER JOIN "works" w ON w."id" = v."work_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE v."id" = $1`,
      [caseRow.resourceId],
    );
    const wv = wvRes.rows[0];
    if (wv) {
      workId = wv.work_id;
      workVersionLabel = wv.label;
      topicId = wv.topic_id;
      topicTitle = wv.topic_title;
      authorId = wv.author_id;
      reportedUserId = wv.author_id;
      categoryId = categoryId ?? wv.category_id;
    }
  }

  // 若关联主题挂载了活动（特别是评论抽奖），所有同场参抽人与发起人均须回避（R027）
  if (topicId) {
    const gaRes = await client.query<{
      id: string;
      owner_id: string;
      state: string;
    }>(
      `SELECT "id"::text, "owner_id"::text, "state"
       FROM "giveaways"
       WHERE "topic_id" = $1
         AND "state" = ANY($2::text[])`,
      [topicId, [...ACTIVE_GIVEAWAY_STATES]],
    );
    if (gaRes.rows.length > 0) {
      hasActiveGiveaway = true;
      for (const g of gaRes.rows) {
        if (!organizerId) organizerId = g.owner_id;
        const pRes = await client.query<{ user_id: string }>(
          `SELECT DISTINCT "user_id"::text
           FROM "giveaway_entries"
           WHERE "giveaway_id" = $1
             AND "state" IN ('entered', 'pending', 'review', 'frozen', 'won')`,
          [g.id],
        );
        for (const r of pRes.rows) participantSet.add(r.user_id);
        // 兼容待审评论报名意图（entry_intents）
        const iRes = await client.query<{ user_id: string }>(
          `SELECT DISTINCT "user_id"::text
           FROM "entry_intents"
           WHERE "giveaway_id" = $1 AND "status" IN ('pending', 'verified', 'review')`,
          [g.id],
        );
        for (const r of iRes.rows) participantSet.add(r.user_id);
      }
    }
  }

  // 举报人列表
  const repRes = await client.query<{ reporter_id: string }>(
    `SELECT DISTINCT "reporter_id"::text FROM "reports" WHERE "case_id" = $1`,
    [caseRow.id],
  );
  const reporterIds = repRes.rows.map((r) => r.reporter_id);

  // 原裁决者（复议回避，R028）
  let originalDeciderId: string | null = null;
  if (options.includeOriginalDecider) {
    const decRes = await client.query<{ actor_id: string | null }>(
      `SELECT "actor_id"::text
       FROM "audit"
       WHERE "target" = $1
         AND "action" IN ('case.decided', 'case.decision.confirm', 'case.decision.dismiss')
         AND "actor_id" IS NOT NULL
       ORDER BY "id" DESC
       LIMIT 1`,
      [`case:${caseRow.id}`],
    );
    originalDeciderId = decRes.rows[0]?.actor_id ?? (caseRow.decidedAt ? caseRow.assigneeId : null);
  }

  return {
    targetType,
    authorId,
    reportedUserId,
    reporterIds,
    originalDeciderId,
    organizerId,
    participantIds: [...participantSet],
    categoryId,
    topicId,
    topicTitle,
    commentFloor,
    workId,
    workVersionLabel,
    hasActiveGiveaway,
  };
}

/**
 * 构建供 authorize() 使用的资源描述。
 */
export function conflictContextToAuthResource(
  ctx: CaseConflictContext,
  extra: Partial<AuthResource> = {},
): AuthResource {
  return {
    authorId: ctx.authorId,
    reportedUserId: ctx.reportedUserId,
    reporterIds: ctx.reporterIds,
    originalDeciderId: ctx.originalDeciderId,
    organizerId: ctx.organizerId,
    participantIds: ctx.participantIds,
    categoryId: ctx.categoryId,
    hasActiveGiveaway: ctx.hasActiveGiveaway,
    ...extra,
  };
}

/**
 * 确认举报目标存在且返回所属分类与作者（禁自报）。
 */
async function resolveReportTarget(
  client: PoolClient,
  targetType: ReportTargetType,
  targetId: string,
): Promise<{
  categoryId: string | null;
  ownerId: string;
  topicId: string | null;
  status: string;
  collapsed?: boolean;
}> {
  if (targetType === "topic") {
    const res = await client.query<{
      id: string;
      category_id: string;
      author_id: string;
      status: string;
    }>(
      `SELECT "id"::text, "category_id"::text, "author_id"::text, "status"
       FROM "topics" WHERE "id" = $1 FOR UPDATE`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row || (row.status !== "published" && row.status !== "locked")) {
      throw new AppError("NOT_FOUND", { message: "被举报主题不存在或已不可见" });
    }
    return { categoryId: row.category_id, ownerId: row.author_id, topicId: row.id, status: row.status };
  }

  if (targetType === "comment") {
    const res = await client.query<{
      id: string;
      topic_id: string;
      author_id: string;
      status: string;
      collapsed: boolean;
      category_id: string;
    }>(
      `SELECT c."id"::text, c."topic_id"::text, c."author_id"::text, c."status", c."collapsed",
              t."category_id"::text
       FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       WHERE c."id" = $1
       FOR UPDATE OF c`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row || row.status !== "published") {
      throw new AppError("NOT_FOUND", { message: "被举报回复不存在或已不可见" });
    }
    return {
      categoryId: row.category_id,
      ownerId: row.author_id,
      topicId: row.topic_id,
      status: row.status,
      collapsed: row.collapsed,
    };
  }

  if (targetType === "user") {
    const res = await client.query<{ id: string; status: string }>(
      `SELECT "id"::text, "status" FROM "users" WHERE "id" = $1`,
      [targetId],
    );
    const row = res.rows[0];
    if (!row || row.status === "erased") {
      throw new AppError("NOT_FOUND", { message: "被举报用户不存在" });
    }
    return { categoryId: null, ownerId: row.id, topicId: null, status: row.status };
  }

  if (targetType === "work_version") {
    const wvRes = await client.query<{
      id: string;
      work_id: string;
      review_state: string;
      published_at: Date | null;
      display_status: string;
      topic_id: string;
      category_id: string;
      author_id: string;
      topic_status: string;
    }>(
      `SELECT v."id"::text, v."work_id"::text, v."review_state", v."published_at",
              w."display_status", w."topic_id"::text,
              t."category_id"::text, t."author_id"::text, t."status" AS topic_status
       FROM "work_versions" v
       INNER JOIN "works" w ON w."id" = v."work_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE v."id" = $1
       FOR UPDATE OF v`,
      [targetId],
    );
    const row = wvRes.rows[0];
    const isPublicVersion =
      Boolean(row) &&
      (row!.topic_status === "published" || row!.topic_status === "locked") &&
      row!.display_status !== "draft" &&
      row!.display_status !== "hidden" &&
      (Boolean(row!.published_at) ||
        row!.review_state === "approved" ||
        row!.review_state === "paused" ||
        row!.review_state === "revoked");
    if (!row || !isPublicVersion) {
      throw new AppError("NOT_FOUND", { message: "被举报作品版本不存在或尚未公开" });
    }
    return {
      categoryId: row.category_id,
      ownerId: row.author_id,
      topicId: row.topic_id,
      status: row.review_state,
    };
  }

  const gRes = await client.query<{
    id: string;
    owner_id: string;
    topic_id: string | null;
    state: string;
  }>(
    `SELECT "id"::text, "owner_id"::text, "topic_id"::text, "state"
     FROM "giveaways" WHERE "id" = $1`,
    [targetId],
  );
  const g = gRes.rows[0];
  if (!g) {
    throw new AppError("NOT_FOUND", { message: "被举报活动不存在" });
  }
  let categoryId: string | null = null;
  if (g.topic_id) {
    const tRes = await client.query<{ category_id: string }>(
      `SELECT "category_id"::text FROM "topics" WHERE "id" = $1`,
      [g.topic_id],
    );
    categoryId = tRes.rows[0]?.category_id ?? null;
  }
  return { categoryId, ownerId: g.owner_id, topicId: g.topic_id, status: g.state };
}

/**
 * 提交举报（M5-04，Q035）：
 * - 支持 topic / comment / user / giveaway
 * - 禁止自报
 * - 每人每目标每未结案件只算一次（reports_case_id_reporter_id_uq）
 * - 3 名非沙盒、信誉 >= 100 的不同有效成员独立举报同一回复灌水时，自动临时折叠并锁定目标生成唯一案件
 */
export async function createReport(params: {
  actor: AuthActor;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  detail?: string;
  requestId: string;
  now?: Date;
  foldMinReports?: number;
  trustedReputation?: number;
}): Promise<{
  caseId: string;
  reportId: string;
  duplicate: boolean;
  eligible: boolean;
  autoFolded: boolean;
  eligibleSpamCount: number;
}> {
  await assertAuthorized(params.actor, "report:create");
  const reporterId = params.actor.id!;
  const now = params.now ?? new Date();
  const moderationCfg = await getEffectiveRuntimeSection("moderation");
  const minReports = params.foldMinReports ?? moderationCfg.foldMinReports ?? FOLD_MIN_REPORTS;
  const minRep = params.trustedReputation ?? moderationCfg.trustedReputation ?? TRUSTED_REPORTER_REPUTATION;

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    // 1. 锁定举报目标并禁自报
    const target = await resolveReportTarget(client, params.targetType, params.targetId);
    if (target.ownerId === reporterId) {
      throw new AppError("FORBIDDEN", { message: "不能举报自己的内容、账号或活动" });
    }

    // 2. 计算举报人是否符合「有效独立举报成员」（非沙盒 + 信誉 >= 100 + 正常状态）
    const reporterRes = await client.query<{
      role: string;
      status: string;
      created_at: Date;
      received_likes: number;
      reputation: number;
      sandbox_until: Date;
    }>(
      `SELECT "role", "status", "created_at", "received_likes", "reputation", "sandbox_until"
       FROM "users" WHERE "id" = $1`,
      [reporterId],
    );
    const repUser = reporterRes.rows[0];
    if (!repUser) {
      throw new AppError("UNAUTHORIZED", { message: "账号不存在" });
    }
    const sandbox = await getUserSandboxStatus(reporterId, { now, client });
    const eligible =
      repUser.status === "active" &&
      !sandbox.inSandbox &&
      repUser.reputation >= minRep;

    const kind = caseKindForReportTarget(params.targetType);
    const priority = priorityForReportReason(params.reason);

    // 3. 事务级咨询锁保证同目标并发举报只生成唯一未决案件
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [`report_case:${kind}:${params.targetId}`],
    );

    let caseId: string;
    const openCaseRes = await client.query<{ id: string; priority: number }>(
      `SELECT "id"::text, "priority"
       FROM "cases"
       WHERE "kind" = $1
         AND "resource_id" = $2
         AND "status" = ANY($3::text[])
       FOR UPDATE
       LIMIT 1`,
      [kind, params.targetId, [...OPEN_CASE_STATUSES]],
    );

    if (openCaseRes.rows[0]) {
      caseId = openCaseRes.rows[0].id;
      if (priority > openCaseRes.rows[0].priority) {
        await client.query(
          `UPDATE "cases" SET "priority" = $2, "updated_at" = $3 WHERE "id" = $1`,
          [caseId, priority, now],
        );
      }
    } else {
      const insCase = await client.query<{ id: string }>(
        `INSERT INTO "cases"
           ("kind", "resource_id", "category_id", "status", "priority", "created_at", "updated_at")
         VALUES ($1, $2, $3, 'open', $4, $5, $5)
         RETURNING "id"::text`,
        [kind, params.targetId, target.categoryId, priority, now],
      );
      caseId = insCase.rows[0]!.id;
    }

    // 4. 插入举报记录（同人同未结案唯一，不重复累加；ON CONFLICT 避免破坏当前 PG 事务）
    let reportId: string;
    let duplicate = false;
    const insReport = await client.query<{ id: string }>(
      `INSERT INTO "reports"
         ("case_id", "reporter_id", "reason", "detail", "eligible", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       ON CONFLICT ("case_id", "reporter_id") DO NOTHING
       RETURNING "id"::text`,
      [caseId, reporterId, params.reason, params.detail?.trim() || null, eligible, now],
    );
    if (insReport.rows[0]) {
      reportId = insReport.rows[0].id;
    } else {
      duplicate = true;
      const existingReport = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "reports" WHERE "case_id" = $1 AND "reporter_id" = $2`,
        [caseId, reporterId],
      );
      reportId = existingReport.rows[0]!.id;
    }

    // 5. 三名非沙盒且信誉 >= 100 的不同成员独立举报同一回复灌水 -> 自动临时折叠
    let autoFolded = false;
    let eligibleSpamCount = 0;
    if (params.targetType === "comment") {
      const cntRes = await client.query<{ cnt: string }>(
        `SELECT count(DISTINCT "reporter_id")::text AS cnt
         FROM "reports"
         WHERE "case_id" = $1
           AND "eligible" = true
           AND "reason" IN ('spam', 'cheating')`,
        [caseId],
      );
      eligibleSpamCount = Number(cntRes.rows[0]?.cnt ?? 0);

      if (eligibleSpamCount >= minReports && !target.collapsed) {
        await client.query(
          `UPDATE "comments"
           SET "collapsed" = true, "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = $1`,
          [params.targetId, now],
        );
        autoFolded = true;

        // 折叠后同步清除主题推荐位引用（docs/21）
        if (target.topicId) {
          await client.query(
            `UPDATE "topics"
             SET "recommended_id" = NULL, "version" = "version" + 1, "updated_at" = $3
             WHERE "id" = $1 AND "recommended_id" = $2`,
            [target.topicId, params.targetId, now],
          );
        }

        await client.query(
          `INSERT INTO "audit"
             ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES (NULL, 'comment.auto_fold', $1, '达到有效灌水举报阈值，临时折叠待复核', $2::jsonb, $3, 'ok')`,
          [
            `comment:${params.targetId}`,
            JSON.stringify({ caseId, eligibleSpamCount, minReports }),
            params.requestId,
          ],
        );

        await enqueueNotification(
          {
            recipientId: target.ownerId,
            eventKey: `mod:auto_fold:${caseId}`,
            kind: "moderation",
            target: {
              topicId: target.topicId ?? undefined,
              commentId: params.targetId,
              title: "你的回复正在复核",
              excerpt: "因收到多次独立举报，该回复已临时折叠，等待版主复核。",
              link: "/appeals",
            },
          },
          client,
        );
      }
    }

    if (!duplicate) {
      await client.query(
        `INSERT INTO "audit"
           ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES ($1, 'report.create', $2, $3, $4::jsonb, $5, 'ok')`,
        [
          reporterId,
          `case:${caseId}`,
          params.reason,
          JSON.stringify({ targetType: params.targetType, targetId: params.targetId, eligible }),
          params.requestId,
        ],
      );
    }

    await client.query("COMMIT");
    return { caseId, reportId, duplicate, eligible, autoFolded, eligibleSpamCount };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 原子领取案件（15 分钟租约；并发领取仅 1 人成功）。
 */
export async function claimCase(params: {
  actor: AuthActor;
  caseId: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; status: "claimed"; assigneeId: string; leaseUntil: string; version: number }> {
  const now = params.now ?? new Date();
  const leaseUntil = new Date(now.getTime() + CASE_CLAIM_LEASE_MS);
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      lease_until: Date | null;
      status: CaseStatus;
      decided_at: Date | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text,
              "assignee_id"::text, "lease_until", "status", "decided_at"
       FROM "cases"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.caseId],
    );
    const c = cRes.rows[0];
    if (!c) {
      throw new AppError("NOT_FOUND", { message: "案件不存在" });
    }
    if (c.status !== "open" && c.status !== "claimed") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅待处理或租约已过期的案件可以领取",
        details: { currentStatus: c.status },
      });
    }

    const conflictCtx = await resolveCaseConflictContext(client, {
      id: c.id,
      kind: c.kind,
      resourceId: c.resource_id,
      categoryId: c.category_id,
      assigneeId: c.assignee_id,
      decidedAt: c.decided_at,
    });

    // 鉴权 + 强回避检查（含 admin/owner）
    const action = conflictCtx.categoryId ? "mod:report" : "case:decide";
    await assertAuthorized(
      params.actor,
      action,
      conflictContextToAuthResource(conflictCtx),
      { now, client },
    );

    // 租约竞争判定：他人持有且未过期 => 409 VERSION_CONFLICT
    if (
      c.status === "claimed" &&
      c.assignee_id &&
      c.assignee_id !== params.actor.id &&
      c.lease_until &&
      c.lease_until.getTime() > now.getTime()
    ) {
      throw new AppError("VERSION_CONFLICT", {
        message: "该案件已被其他管理员/版主领取，租约尚未到期",
        details: { leaseUntil: c.lease_until.toISOString() },
      });
    }

    const updated = await client.query<{ version: string }>(
      `UPDATE "cases"
       SET "status" = 'claimed',
           "assignee_id" = $2,
           "lease_until" = $3,
           "version" = "version" + 1,
           "updated_at" = $4
       WHERE "id" = $1
       RETURNING "version"::text`,
      [c.id, params.actor.id!, leaseUntil, now],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'case.claim', $2, '领取审核案件（15 分钟租约）', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id!,
        `case:${c.id}`,
        JSON.stringify({ leaseUntil: leaseUntil.toISOString() }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      id: c.id,
      status: "claimed",
      assigneeId: params.actor.id!,
      leaseUntil: leaseUntil.toISOString(),
      version: Number(updated.rows[0]!.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 案件移交（利益冲突回避或无权处理时释放领取租约，退回无冲突人员队列）。
 */
export async function transferCase(params: {
  actor: AuthActor;
  caseId: string;
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; status: "open"; version: number }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "移交原因须为 5–500 个字符" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      status: CaseStatus;
      version: string;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text,
              "assignee_id"::text, "status", "version"::text
       FROM "cases"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.caseId],
    );
    const c = cRes.rows[0];
    if (!c) {
      throw new AppError("NOT_FOUND", { message: "案件不存在" });
    }
    if (c.status !== "open" && c.status !== "claimed" && c.status !== "appealed") {
      throw new AppError("VERSION_CONFLICT", { message: "已结案件不可移交" });
    }

    // 校验调用者至少为本区版主或管理员/所有者（允许在利益冲突情况下主动移交）
    const accessCheck = await authorize(
      params.actor,
      c.category_id ? "mod:access" : "admin:access",
      { categoryId: c.category_id },
      { now, client },
    );
    if (!accessCheck.allowed) {
      throw new AppError(accessCheck.code ?? "FORBIDDEN", { message: accessCheck.reason });
    }

    const nextStatus = c.status === "appealed" ? "appealed" : "open";
    const updated = await client.query<{ version: string }>(
      `UPDATE "cases"
       SET "status" = $2,
           "assignee_id" = NULL,
           "lease_until" = NULL,
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "id" = $1
       RETURNING "version"::text`,
      [c.id, nextStatus, now],
    );

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'case.transfer', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id,
        `case:${c.id}`,
        reason,
        JSON.stringify({ previousAssigneeId: c.assignee_id, nextStatus }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'case.transferred', $2, $3, $4::jsonb, 'pending', 0, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `case.transferred:${c.id}:v${updated.rows[0]!.version}`,
        c.id,
        updated.rows[0]!.version,
        JSON.stringify({ caseId: c.id, fromUserId: params.actor.id, categoryId: c.category_id, reason }),
        now,
      ],
    );

    await client.query("COMMIT");
    return { id: c.id, status: "open", version: Number(updated.rows[0]!.version) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 案件裁决（confirm / dismiss / uphold / overturn）：
 * - 全站强制利益冲突回避（403 RECUSAL_REQUIRED）
 * - 确认灌水可扣 5 信誉（幂等）并触发 30 日内受邀人复核案件（禁自动连坐）
 * - 若为 invite_review 确认协同，按 case_id 唯一冻结发码 14 日、扣 10 信誉
 * - 可选发布脱敏公开裁决摘要到 rulings 表
 */
export async function decideCase(params: {
  actor: AuthActor;
  caseId: string;
  decision: "confirm" | "dismiss" | "uphold" | "overturn";
  reason: string;
  publicSummary?: string;
  hideTarget?: boolean;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; status: CaseStatus; decision: string; version: number; inviteReviewCaseId: string | null }> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "裁决原因须为 5–500 个字符" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      status: CaseStatus;
      decided_at: Date | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text,
              "assignee_id"::text, "status", "decided_at"
       FROM "cases"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.caseId],
    );
    const c = cRes.rows[0];
    if (!c) {
      throw new AppError("NOT_FOUND", { message: "案件不存在" });
    }
    if (c.status === "resolved" || c.status === "dismissed" || c.status === "closed") {
      throw new AppError("VERSION_CONFLICT", { message: "该案件已完成裁决" });
    }

    const conflictCtx = await resolveCaseConflictContext(
      client,
      {
        id: c.id,
        kind: c.kind,
        resourceId: c.resource_id,
        categoryId: c.category_id,
        assigneeId: c.assignee_id,
        decidedAt: c.decided_at,
      },
      { includeOriginalDecider: c.status === "appealed" },
    );

    const isAppealStage = c.status === "appealed";
    const requiredAction = isAppealStage
      ? "appeal:decide"
      : conflictCtx.categoryId
        ? "mod:review"
        : "case:decide";

    // 全站强制回避检查 + 实时权限核验
    await assertAuthorized(
      params.actor,
      requiredAction,
      conflictContextToAuthResource(conflictCtx),
      { now, client },
    );

    const nextStatus: CaseStatus = params.decision === "dismiss" ? "dismissed" : "resolved";
    const updated = await client.query<{ version: string }>(
      `UPDATE "cases"
       SET "status" = $2,
           "decision" = $3,
           "reason" = $4,
           "assignee_id" = $5,
           "lease_until" = NULL,
           "decided_at" = $6,
           "version" = "version" + 1,
           "updated_at" = $6
       WHERE "id" = $1
       RETURNING "version"::text`,
      [c.id, nextStatus, params.decision, reason, params.actor.id!, now],
    );

    let inviteReviewCaseId: string | null = null;

    if (params.decision === "confirm") {
      if (c.kind === "invite_review") {
        await applyInviteCoordinationPenalty(client, {
          caseId: c.id,
          inviterId: c.resource_id,
          actorId: params.actor.id!,
          reason,
          requestId: params.requestId,
          now,
        });
      } else {
        // 确认内容违规：按需隐藏目标
        if (conflictCtx.targetType === "comment" && (params.hideTarget ?? true)) {
          await client.query(
            `UPDATE "comments"
             SET "status" = 'hidden', "collapsed" = true, "version" = "version" + 1, "updated_at" = $2
             WHERE "id" = $1`,
            [c.resource_id, now],
          );
          if (conflictCtx.topicId) {
            await clearAcceptanceIfMatches(client, {
              topicId: conflictCtx.topicId,
              commentId: c.resource_id,
              reason: "comment_hidden",
              now,
            });
            await client.query(
              `UPDATE "topics"
               SET "recommended_id" = NULL, "version" = "version" + 1, "updated_at" = $3
               WHERE "id" = $1 AND "recommended_id" = $2`,
              [conflictCtx.topicId, c.resource_id, now],
            );
          }
        } else if (conflictCtx.targetType === "topic" && (params.hideTarget ?? true)) {
          await client.query(
            `UPDATE "topics"
             SET "status" = 'hidden', "version" = "version" + 1, "updated_at" = $2
             WHERE "id" = $1`,
            [c.resource_id, now],
          );
        }

        // 确认重复灌水：扣 5 信誉（幂等）并触发 30 日受邀人复核案件（禁自动连坐）
        if (conflictCtx.reportedUserId) {
          const repKey = `case_confirm_spam:${c.id}`;
          const repRes = await client.query<{ id: string }>(
            `INSERT INTO "reputation_events" ("user_id", "source_key", "delta", "reason", "created_at", "updated_at")
             VALUES ($1, $2, $3, $4, $5, $5)
             ON CONFLICT ("source_key") DO NOTHING
             RETURNING "id"::text`,
            [
              conflictCtx.reportedUserId,
              repKey,
              CONFIRMED_SPAM_REP_PENALTY,
              `案件 #${c.id} 确认违规`,
              now,
            ],
          );
          if (repRes.rows.length > 0) {
            await client.query(
              `UPDATE "users"
               SET "reputation" = "reputation" + $2, "updated_at" = $3
               WHERE "id" = $1`,
              [conflictCtx.reportedUserId, CONFIRMED_SPAM_REP_PENALTY, now],
            );
          }

          const invReview = await maybeCreateInviteReviewCase(client, {
            inviteeId: conflictCtx.reportedUserId,
            sourceCaseId: c.id,
            reason,
            requestId: params.requestId,
            now,
          });
          inviteReviewCaseId = invReview.caseId;
        }
      }
    } else if (params.decision === "dismiss") {
      // 驳回举报：如先前自动折叠则恢复展开
      if (conflictCtx.targetType === "comment") {
        await client.query(
          `UPDATE "comments"
           SET "collapsed" = false, "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = $1 AND "collapsed" = true AND "status" = 'published'`,
          [c.resource_id, now],
        );
      }
    }

    // 写入脱敏公开裁决摘要（需调用方明确提供 publicSummary）
    if (params.publicSummary && params.publicSummary.trim().length >= 5) {
      await client.query(
        `INSERT INTO "rulings" ("case_id", "public_summary", "status", "published_at", "created_at", "updated_at")
         VALUES ($1, $2, 'published', $3, $3, $3)
         ON CONFLICT ("case_id") DO UPDATE
           SET "public_summary" = EXCLUDED."public_summary",
               "status" = 'published',
               "published_at" = EXCLUDED."published_at",
               "version" = "rulings"."version" + 1,
               "updated_at" = EXCLUDED."updated_at"`,
        [c.id, params.publicSummary.trim().slice(0, 1000), now],
      );
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'case.decided', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id!,
        `case:${c.id}`,
        reason,
        JSON.stringify({ decision: params.decision, nextStatus, inviteReviewCaseId }),
        params.requestId,
      ],
    );

    if (conflictCtx.reportedUserId) {
      await enqueueNotification(
        {
          recipientId: conflictCtx.reportedUserId,
          eventKey: `mod:case_decided:${c.id}:${params.decision}`,
          kind: "moderation",
          target: {
            title: params.decision === "dismiss" ? "相关举报已驳回" : "治理裁决通知",
            excerpt: reason.slice(0, 160),
            link: `/appeals/${c.id}`,
          },
        },
        client,
      );

      await enqueueDomainMailJob({
        client,
        userId: conflictCtx.reportedUserId,
        template: isAppealStage ? "appeal_result" : "moderation_notice",
        eventKey: `mail:${isAppealStage ? "appeal_result" : "moderation_notice"}:${c.id}:${params.decision}`,
        variables: {
          id: c.id,
          decision: params.decision,
        },
      });
    }

    await client.query("COMMIT");
    return {
      id: c.id,
      status: nextStatus,
      decision: params.decision,
      version: Number(updated.rows[0]!.version),
      inviteReviewCaseId,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 分区处置动作（warn / mute / unmute，docs/21，docs/23，R026）：
 * - 目标用户与分类由案件严格推导，不接受前端传入跨区用户
 * - mute 仅允许 hours = 1 | 6 | 24
 * - 禁止处罚其他在任管理人员（moderator/admin/owner）
 * - 写入 restrictions(category_id = case.category_id)，仅影响该分类，到点自动恢复
 */
export async function executeCaseLocalAction(params: {
  actor: AuthActor;
  caseId: string;
  action: "warn" | "mute" | "unmute";
  hours?: 1 | 6 | 24;
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; action: "warn" | "mute" | "unmute"; targetUserId: string; categoryId: string; endsAt: string | null }> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "处置原因须为 5–500 个字符" });
  }
  if (params.action === "mute" && params.hours !== 1 && params.hours !== 6 && params.hours !== 24) {
    throw new AppError("VALIDATION_ERROR", { message: "分区禁言时长仅允许 1、6 或 24 小时" });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const cRes = await client.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      assignee_id: string | null;
      decided_at: Date | null;
    }>(
      `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text, "assignee_id"::text, "decided_at"
       FROM "cases" WHERE "id" = $1 FOR UPDATE`,
      [params.caseId],
    );
    const c = cRes.rows[0];
    if (!c) {
      throw new AppError("NOT_FOUND", { message: "案件不存在" });
    }

    const conflictCtx = await resolveCaseConflictContext(client, {
      id: c.id,
      kind: c.kind,
      resourceId: c.resource_id,
      categoryId: c.category_id,
      assigneeId: c.assignee_id,
      decidedAt: c.decided_at,
    });
    if (!conflictCtx.categoryId || !conflictCtx.reportedUserId) {
      throw new AppError("VALIDATION_ERROR", {
        message: "该案件无法推导所属分类或目标用户，请改用全站处置流程",
      });
    }

    // 敏感限制（mute/unmute）强制要求近期二步认证（docs/21）
    if ((params.action === "mute" || params.action === "unmute") && !params.actor.recentlyElevated) {
      throw new AppError("REAUTH_REQUIRED", {
        message: "分区禁言或解禁要求 5 分钟内完成身份再认证",
      });
    }

    // 实时查询目标用户全局角色与是否持有任意生效版主任期，防止版主处罚其他在任管理人员（docs/21）
    const targetUserRes = await client.query<{
      role: "user" | "moderator" | "admin" | "owner";
      has_active_scope: boolean;
    }>(
      `SELECT
         u."role",
         EXISTS (
           SELECT 1 FROM "moderator_scopes" ms
           WHERE ms."user_id" = u."id"
             AND ms."state" = 'active'
             AND ms."starts_at" <= $2
             AND ms."ends_at" > $2
         ) AS has_active_scope
       FROM "users" u
       WHERE u."id" = $1`,
      [conflictCtx.reportedUserId, now],
    );
    const targetRow = targetUserRes.rows[0];
    const effectiveTargetRole: "user" | "moderator" | "admin" | "owner" =
      targetRow?.role === "owner"
        ? "owner"
        : targetRow?.role === "admin"
          ? "admin"
          : targetRow?.role === "moderator" || targetRow?.has_active_scope
            ? "moderator"
            : "user";

    const requiredAuthAction = params.action === "warn" ? "mod:report" : "mod:mute";
    await assertAuthorized(
      params.actor,
      requiredAuthAction,
      conflictContextToAuthResource(conflictCtx, {
        targetUserId: conflictCtx.reportedUserId,
        targetRole: effectiveTargetRole,
      }),
      { now, client },
    );

    // 对 warn 同样禁止版主处罚其他在任管理人员（须上报管理员）
    if (
      params.action === "warn" &&
      (effectiveTargetRole === "moderator" ||
        effectiveTargetRole === "admin" ||
        effectiveTargetRole === "owner")
    ) {
      throw new AppError("FORBIDDEN", {
        message: "不得以分区版主身份警告或处罚其他在任管理人员，请上报管理员",
      });
    }

    let resultId = c.id;
    let endsAt: Date | null = null;

    if (params.action === "mute") {
      endsAt = new Date(now.getTime() + params.hours! * 60 * 60 * 1000);
      const ins = await client.query<{ id: string }>(
        `INSERT INTO "restrictions"
           ("user_id", "case_id", "category_id", "kind", "starts_at", "ends_at", "created_at", "updated_at")
         VALUES ($1, $2, $3, 'mute', $4, $5, $4, $4)
         RETURNING "id"::text`,
        [conflictCtx.reportedUserId, c.id, conflictCtx.categoryId, now, endsAt],
      );
      resultId = ins.rows[0]!.id;
    } else if (params.action === "unmute") {
      await client.query(
        `UPDATE "restrictions"
         SET "revoked_at" = $3, "updated_at" = $3
         WHERE "user_id" = $1
           AND "category_id" = $2
           AND "kind" = 'mute'
           AND "revoked_at" IS NULL`,
        [conflictCtx.reportedUserId, conflictCtx.categoryId, now],
      );
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id!,
        `case.local_${params.action}`,
        `case:${c.id}`,
        reason,
        JSON.stringify({
          targetUserId: conflictCtx.reportedUserId,
          categoryId: conflictCtx.categoryId,
          hours: params.hours ?? null,
          endsAt: endsAt ? endsAt.toISOString() : null,
        }),
        params.requestId,
      ],
    );

    await enqueueNotification(
      {
        recipientId: conflictCtx.reportedUserId,
        eventKey: `mod:local_${params.action}:${c.id}:${now.getTime()}`,
        kind: "moderation",
        target: {
          title:
            params.action === "warn"
              ? "分区治理警告"
              : params.action === "mute"
                ? `分区禁言 ${params.hours} 小时`
                : "分区禁言已解除",
          excerpt: reason.slice(0, 160),
          link: "/appeals",
        },
      },
      client,
    );

    await client.query("COMMIT");
    return {
      id: resultId,
      action: params.action,
      targetUserId: conflictCtx.reportedUserId,
      categoryId: conflictCtx.categoryId,
      endsAt: endsAt ? endsAt.toISOString() : null,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export type ModerationActionType =
  | "approve"
  | "reject"
  | "hide"
  | "restore"
  | "fold"
  | "unfold"
  | "lock"
  | "unlock"
  | "pin"
  | "unpin"
  | "feature"
  | "unfeature"
  | "move";

/**
 * 主题/回复管理动作执行（含双区 move 锁定校验，R025）：
 * - move 必须同时锁定源分类、目标分类与主题行，且同时拥有源区与目标区生效 move 权限
 * - 挂载进行中活动禁移区（409 TOPIC_ACTIVITY_CONFLICT）
 * - 移区清除原区置顶/精华、重分配未决案件并释放旧领取租约
 */
export async function executeModerationAction(params: {
  actor: AuthActor;
  action: ModerationActionType;
  ids: string[];
  versions: Record<string, number>;
  reason: string;
  targetType?: "topic" | "comment";
  until?: string;
  targetCategoryId?: string;
  requestId: string;
  now?: Date;
}): Promise<{ items: Array<{ id: string; ok: boolean; status: "succeeded" | "failed"; code?: string; message?: string }> }> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", { message: "管理原因须为 5–500 个字符" });
  }

  const targetType = params.targetType ?? "topic";
  const items: Array<{ id: string; ok: boolean; status: "succeeded" | "failed"; code?: string; message?: string }> = [];

  // 在进入事务循环与 connect() 之前预读运行时配置，避免持连接期间二次借连接导致池死锁
  const preloadedGrowthCfg =
    targetType === "topic" && params.action === "approve"
      ? await getEffectiveRuntimeSection("growth")
      : null;
  const [preloadedCommunityCfg, preloadedModCfg] =
    targetType === "topic" && params.action === "pin"
      ? await Promise.all([
          getEffectiveRuntimeSection("community"),
          getEffectiveRuntimeSection("moderators"),
        ])
      : [null, null];

  for (const id of params.ids) {
    const client = await getAppPool().connect();
    try {
      await client.query("BEGIN");
      const expectedVersion = params.versions[id];

      if (targetType === "comment") {
        const cRes = await client.query<{
          id: string;
          topic_id: string;
          author_id: string;
          body_md: string;
          status: string;
          collapsed: boolean;
          floor: string | null;
          version: string;
          category_id: string;
        }>(
          `SELECT c."id"::text, c."topic_id"::text, c."author_id"::text, c."body_md", c."status", c."collapsed",
                  c."floor"::text, c."version"::text, t."category_id"::text
           FROM "comments" c
           INNER JOIN "topics" t ON t."id" = c."topic_id"
           WHERE c."id" = $1
           FOR UPDATE OF c`,
          [id],
        );
        const c = cRes.rows[0];
        if (!c) {
          throw new AppError("NOT_FOUND", { message: "回复不存在" });
        }
        if (expectedVersion !== undefined && Number(c.version) !== expectedVersion) {
          throw new AppError("VERSION_CONFLICT", { message: "内容版本已变更，请刷新后重试" });
        }

        const conflictCtx = await resolveCaseConflictContext(client, {
          id: `0`,
          kind: "report_comment",
          resourceId: c.id,
          categoryId: c.category_id,
          assigneeId: null,
          decidedAt: null,
        });
        await assertAuthorized(
          params.actor,
          "mod:review",
          conflictContextToAuthResource(conflictCtx),
          { now, client },
        );

        if (params.action === "approve") {
          let nextFloor = c.floor;
          if (!nextFloor) {
            const bump = await client.query<{ last_floor: string }>(
              `UPDATE "topics" SET "last_floor" = "last_floor" + 1, "reply_count" = "reply_count" + 1,
                "last_visible_floor" = GREATEST(COALESCE("last_visible_floor", 0), "last_floor" + 1),
                "last_bump_at" = $2, "updated_at" = $2
               WHERE "id" = $1 RETURNING "last_floor"::text`,
              [c.topic_id, now],
            );
            nextFloor = bump.rows[0]!.last_floor;
          }
          const updatedCm = await client.query<{ version: string; body_html: string }>(
            `UPDATE "comments"
             SET "status" = 'published', "floor" = $2, "published_at" = COALESCE("published_at", $3),
                 "version" = "version" + 1, "updated_at" = $3
             WHERE "id" = $1
             RETURNING "version"::text, "body_html"`,
            [c.id, nextFloor, now],
          );
          const approvedCmVersion = Number(updatedCm.rows[0]!.version);
          // 同步回填待审回复中的外链 /jump/{ref}（RC2-F001）
          if (c.status === "pending_review" || updatedCm.rows[0]!.body_html.includes("data-outbound-token")) {
            const renderedCm = await renderMarkdown(c.body_md, {
              appUrl: process.env.APP_URL ?? "http://127.0.0.1:3000",
              isPreview: false,
              scopePrefix: `c-${c.id}`,
            });
            if (renderedCm.outboundLinks.length > 0) {
              const existingCmLinks = await client.query<{ cnt: string }>(
                `SELECT count(*)::text AS cnt FROM "outbound_links"
                 WHERE "source_type" = 'comment' AND "source_id" = $1 AND "state" = 'active'`,
                [c.id],
              );
              if (Number(existingCmLinks.rows[0]?.cnt ?? "0") === 0) {
                const jumpMap = await createOutboundLinks(client, {
                  sourceType: "comment",
                  sourceId: c.id,
                  sourceVersion: approvedCmVersion,
                  links: renderedCm.outboundLinks,
                });
                const finalCmHtml = applyOutboundJumpMap(renderedCm.html, jumpMap);
                await client.query(`UPDATE "comments" SET "body_html" = $2 WHERE "id" = $1`, [
                  c.id,
                  finalCmHtml,
                ]);
              }
            }
          }
          // 同步结算该待审评论可能关联的评论抽奖报名意图（R019/R021）
          if (c.status === "pending_review") {
            await settlePendingCommentEntryOnPublish(client, {
              topicId: c.topic_id,
              commentId: c.id,
              commentVersion: approvedCmVersion,
              commentAuthorId: c.author_id,
              bodyMd: c.body_md,
              assignedFloor: Number(nextFloor),
              now,
            });
            await client.query(
              `INSERT INTO "outbox" ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
               VALUES ($1, 'comment.published', $2, $3, $4::jsonb, 'pending', 0, $5)
               ON CONFLICT ("event_key") DO NOTHING`,
              [
                `comment.published:${c.id}:v${approvedCmVersion}`,
                c.id,
                approvedCmVersion,
                JSON.stringify({ commentId: c.id, topicId: c.topic_id, authorId: c.author_id }),
                now,
              ],
            );
          }
        } else if (params.action === "reject" || params.action === "hide") {
          await client.query(
            `UPDATE "comments" SET "status" = 'hidden', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
            [c.id, now],
          );
          await clearAcceptanceIfMatches(client, {
            topicId: c.topic_id,
            commentId: c.id,
            reason: "comment_hidden",
            now,
          });
          await client.query(
            `UPDATE "topics" SET "recommended_id" = NULL, "version" = "version" + 1, "updated_at" = $3
             WHERE "id" = $1 AND "recommended_id" = $2`,
            [c.topic_id, c.id, now],
          );
        } else if (params.action === "restore") {
          await client.query(
            `UPDATE "comments" SET "status" = 'published', "collapsed" = false, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
            [c.id, now],
          );
        } else if (params.action === "fold") {
          await client.query(
            `UPDATE "comments" SET "collapsed" = true, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
            [c.id, now],
          );
          await client.query(
            `UPDATE "topics" SET "recommended_id" = NULL, "version" = "version" + 1, "updated_at" = $3
             WHERE "id" = $1 AND "recommended_id" = $2`,
            [c.topic_id, c.id, now],
          );
        } else if (params.action === "unfold") {
          await client.query(
            `UPDATE "comments" SET "collapsed" = false, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
            [c.id, now],
          );
        } else {
          throw new AppError("VALIDATION_ERROR", { message: `回复不支持动作 ${params.action}` });
        }

        await client.query(
          `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
          [params.actor.id!, `comment.${params.action}`, `comment:${c.id}`, reason, JSON.stringify({ action: params.action }), params.requestId],
        );

        // 审核/驳回/隐藏评论时同步关闭对应的待审/风控案件，避免滞留队列引发重复审核冲突
        if (params.action === "approve" || params.action === "reject" || params.action === "hide") {
          await client.query(
            `UPDATE "cases"
             SET "status" = 'resolved',
                 "decision" = $2,
                 "reason" = $3,
                 "assignee_id" = $4,
                 "lease_until" = NULL,
                 "decided_at" = COALESCE("decided_at", $5),
                 "version" = "version" + 1,
                 "updated_at" = $5
             WHERE "kind" IN ('risk_comment', 'turnstile_comment')
               AND "resource_id" = $1
               AND "status" IN ('open', 'claimed')`,
            [c.id, params.action, reason, params.actor.id!, now],
          );
        }

        await client.query("COMMIT");
        items.push({ id, ok: true, status: "succeeded" });
        continue;
      }

      // ===== Topic Actions =====
      if (params.action === "move") {
        const destCatId = params.targetCategoryId;
        if (!destCatId) {
          throw new AppError("VALIDATION_ERROR", { message: "移区必须指定目标分类 categoryId" });
        }
        const preRes = await client.query<{ category_id: string }>(
          `SELECT "category_id"::text FROM "topics" WHERE "id" = $1`,
          [id],
        );
        const srcCatId = preRes.rows[0]?.category_id;
        if (!srcCatId) {
          throw new AppError("NOT_FOUND", { message: "主题不存在" });
        }
        if (srcCatId === destCatId) {
          throw new AppError("VALIDATION_ERROR", { message: "目标分类不能与当前分类相同" });
        }

        // 严格按 ID 升序同时锁源区与目标区，防死锁
        const lockCats = BigInt(srcCatId) < BigInt(destCatId) ? [srcCatId, destCatId] : [destCatId, srcCatId];
        const catRes = await client.query<{ id: string; status: string }>(
          `SELECT "id"::text, "status" FROM "categories" WHERE "id" = ANY($1::bigint[]) ORDER BY "id" ASC FOR UPDATE`,
          [lockCats],
        );
        const destCat = catRes.rows.find((r) => r.id === destCatId);
        if (!destCat || destCat.status !== "active") {
          throw new AppError("NOT_FOUND", { message: "目标分类不存在或已停用" });
        }

        const tRes = await client.query<{
          id: string;
          author_id: string;
          category_id: string;
          version: string;
        }>(
          `SELECT "id"::text, "author_id"::text, "category_id"::text, "version"::text
           FROM "topics" WHERE "id" = $1 FOR UPDATE`,
          [id],
        );
        const topic = tRes.rows[0];
        if (!topic) {
          throw new AppError("NOT_FOUND", { message: "主题不存在" });
        }
        if (expectedVersion !== undefined && Number(topic.version) !== expectedVersion) {
          throw new AppError("VERSION_CONFLICT", { message: "主题版本已变更，请刷新后重试" });
        }

        // 检查活跃活动（docs/21：活动开放至开奖结案前禁止随意移区）
        const gaRes = await client.query<{ id: string }>(
          `SELECT "id"::text FROM "giveaways" WHERE "topic_id" = $1 AND "state" = ANY($2::text[]) LIMIT 1`,
          [topic.id, [...ACTIVE_GIVEAWAY_STATES]],
        );
        const hasActiveGiveaway = gaRes.rows.length > 0;

        await assertAuthorized(
          params.actor,
          "mod:move",
          {
            authorId: topic.author_id,
            categoryId: topic.category_id,
            targetCategoryId: destCatId,
            hasActiveGiveaway,
          },
          { now, client },
        );

        // 执行移区：清除原区置顶/精华
        await client.query(
          `UPDATE "topics"
           SET "category_id" = $2,
               "featured" = false,
               "pin_scope" = NULL,
               "pin_until" = NULL,
               "version" = "version" + 1,
               "updated_at" = $3
           WHERE "id" = $1`,
          [topic.id, destCatId, now],
        );

        // 重分配未决案件并释放旧租约
        await client.query(
          `UPDATE "cases"
           SET "category_id" = $2,
               "assignee_id" = NULL,
               "lease_until" = NULL,
               "status" = CASE WHEN "status" = 'claimed' THEN 'open' ELSE "status" END,
               "updated_at" = $3
           WHERE "status" IN ('open', 'claimed', 'appealed')
             AND (
               ("kind" IN ('report_topic', 'risk_topic', 'turnstile_topic', 'topic_request') AND "resource_id" = $1)
               OR ("kind" IN ('report_comment', 'risk_comment', 'turnstile_comment') AND "resource_id" IN (
                 SELECT "id" FROM "comments" WHERE "topic_id" = $1
               ))
               OR ("kind" = 'report_work_version' AND "resource_id" IN (
                 SELECT v."id"
                 FROM "work_versions" v
                 INNER JOIN "works" w ON w."id" = v."work_id"
                 WHERE w."topic_id" = $1
               ))
             )`,
          [topic.id, destCatId, now],
        );

        await client.query(
          `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
           VALUES ($1, 'topic.move', $2, $3, $4::jsonb, $5, 'ok')`,
          [params.actor.id!, `topic:${topic.id}`, reason, JSON.stringify({ from: topic.category_id, to: destCatId }), params.requestId],
        );

        await client.query("COMMIT");
        items.push({ id, ok: true, status: "succeeded" });
        continue;
      }

      // 其余主题动作
      const tRes = await client.query<{
        id: string;
        author_id: string;
        category_id: string;
        kind: string;
        body_md: string;
        body_html: string;
        status: string;
        version: string;
      }>(
        `SELECT "id"::text, "author_id"::text, "category_id"::text, "kind", "body_md", "body_html", "status", "version"::text
         FROM "topics" WHERE "id" = $1 FOR UPDATE`,
        [id],
      );
      const topic = tRes.rows[0];
      if (!topic) {
        throw new AppError("NOT_FOUND", { message: "主题不存在" });
      }
      if (expectedVersion !== undefined && Number(topic.version) !== expectedVersion) {
        throw new AppError("VERSION_CONFLICT", { message: "主题版本已变更，请刷新后重试" });
      }

      const authAction =
        params.action === "lock" || params.action === "unlock"
          ? "mod:lock"
          : params.action === "pin" || params.action === "unpin"
            ? "mod:pin"
            : params.action === "feature" || params.action === "unfeature"
              ? "mod:feature"
              : "mod:review";

      await assertAuthorized(
        params.actor,
        authAction,
        { authorId: topic.author_id, categoryId: topic.category_id },
        { now, client },
      );

      if (params.action === "approve") {
        const wasPendingReview = topic.status === "pending_review";
        const approvedRes = await client.query<{ version: string }>(
          `UPDATE "topics"
           SET "status" = 'published',
               "published_at" = COALESCE("published_at", $2),
               "last_bump_at" = COALESCE("last_bump_at", $2),
               "version" = "version" + 1,
               "updated_at" = $2
           WHERE "id" = $1
           RETURNING "version"::text`,
          [topic.id, now],
        );
        const approvedVersion = Number(approvedRes.rows[0]!.version);

        // RC2-F001：沙盒待审主题审核放行时回填 outbound_links 与 /jump/{ref}
        if (wasPendingReview || topic.body_html.includes("data-outbound-token")) {
          const renderedTopic = await renderMarkdown(topic.body_md, {
            appUrl: process.env.APP_URL ?? "http://127.0.0.1:3000",
            isPreview: false,
          });
          if (renderedTopic.outboundLinks.length > 0) {
            const existingLinks = await client.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM "outbound_links"
               WHERE "source_type" = 'topic' AND "source_id" = $1 AND "state" = 'active'`,
              [topic.id],
            );
            if (Number(existingLinks.rows[0]?.cnt ?? "0") === 0) {
              const jumpMap = await createOutboundLinks(client, {
                sourceType: "topic",
                sourceId: topic.id,
                sourceVersion: approvedVersion,
                links: renderedTopic.outboundLinks,
              });
              const finalHtml = applyOutboundJumpMap(renderedTopic.html, jumpMap);
              await client.query(`UPDATE "topics" SET "body_html" = $2 WHERE "id" = $1`, [
                topic.id,
                finalHtml,
              ]);
            }
          }
        }

        // 审核放行后补发标签计数、搜索同步、成长延时成熟事件与 first_topic 任务（RC2-F008）
        if (wasPendingReview) {
          await client.query(
            `UPDATE "tags" SET "usage" = "usage" + 1
             WHERE "id" IN (SELECT "tag_id" FROM "topic_tags" WHERE "topic_id" = $1)`,
            [topic.id],
          );
          await client.query(
            `INSERT INTO "outbox"
               ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
             VALUES ($1, 'topic.published', $2, $3, $4::jsonb, 'pending', 0, $5)
             ON CONFLICT ("event_key") DO NOTHING`,
            [
              `topic.published:${topic.id}:v${approvedVersion}`,
              topic.id,
              approvedVersion,
              JSON.stringify({
                topicId: topic.id,
                authorId: topic.author_id,
                categoryId: topic.category_id,
                kind: topic.kind,
              }),
              now,
            ],
          );

          const growthCfg = preloadedGrowthCfg!;
          const matureAt = new Date(now.getTime() + (growthCfg.events.matureHours ?? 24) * 3600_000);
          await client.query(
            `INSERT INTO "outbox"
               ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
             VALUES ($1, 'content.matured', $2, 1, $3::jsonb, 'pending', 0, $4)
             ON CONFLICT ("event_key") DO NOTHING`,
            [
              `content.matured:topic:${topic.id}`,
              topic.author_id,
              JSON.stringify({
                userId: topic.author_id,
                sourceKey: `topic:${topic.id}`,
                rawXp: growthCfg.events.topic.xp,
                reason: "主题公开满期成长奖励",
              }),
              matureAt,
            ],
          );

          await client.query("SAVEPOINT sp_approve_first_topic");
          try {
            await recordTaskEvent(client, {
              userId: topic.author_id,
              event: "first_topic",
              eventKey: `first_topic:${topic.id}`,
              delta: 1,
              now,
            });
            await client.query("RELEASE SAVEPOINT sp_approve_first_topic");
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT sp_approve_first_topic").catch(() => {});
            await client.query("RELEASE SAVEPOINT sp_approve_first_topic").catch(() => {});
          }
        }
      } else if (params.action === "reject" || params.action === "hide") {
        await client.query(
          `UPDATE "topics" SET "status" = 'hidden', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
          [topic.id, now],
        );
        // 隐藏/拒绝主题时同步暂停其挂载的活跃活动，避免留孤儿活动（docs/21, docs/22）
        await client.query(
          `UPDATE "giveaways"
           SET "state" = 'paused', "version" = "version" + 1, "updated_at" = $2
           WHERE "topic_id" = $1
             AND "state" = ANY($3::text[])
             AND "state" <> 'paused'`,
          [topic.id, now, [...ACTIVE_GIVEAWAY_STATES]],
        );
      } else if (params.action === "restore") {
        await client.query(
          `UPDATE "topics" SET "status" = 'published', "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
          [topic.id, now],
        );
      } else if (params.action === "lock") {
        const lockUntil = params.until ? new Date(params.until) : null;
        await client.query(
          `UPDATE "topics" SET "locked" = true, "locked_until" = $2, "version" = "version" + 1, "updated_at" = $3 WHERE "id" = $1`,
          [topic.id, lockUntil, now],
        );
      } else if (params.action === "unlock") {
        await client.query(
          `UPDATE "topics" SET "locked" = false, "locked_until" = NULL, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
          [topic.id, now],
        );
      } else if (params.action === "pin") {
        const pinCnt = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM "topics"
           WHERE "category_id" = $1 AND "pin_scope" = 'category' AND ("pin_until" IS NULL OR "pin_until" > $2) AND "id" <> $3`,
          [topic.category_id, now, topic.id],
        );
        const communityCfg = preloadedCommunityCfg!;
        const modCfg = preloadedModCfg!;
        const maxCategoryPins = communityCfg.maxPinCount ?? MAX_CATEGORY_PINS;
        const maxModPinDays = modCfg.maxPinDays ?? MAX_MOD_PIN_DAYS;
        if (Number(pinCnt.rows[0]?.cnt ?? 0) >= maxCategoryPins) {
          throw new AppError("VALIDATION_ERROR", { message: `每个分类最多同时置顶 ${maxCategoryPins} 条主题` });
        }
        const defaultUntil = new Date(now.getTime() + DEFAULT_MOD_PIN_HOURS * 3600_000);
        const maxUntil = new Date(now.getTime() + maxModPinDays * 24 * 3600_000);
        const reqUntil = params.until ? new Date(params.until) : defaultUntil;
        const effectiveUntil = reqUntil.getTime() > maxUntil.getTime() ? maxUntil : reqUntil;
        await client.query(
          `UPDATE "topics" SET "pin_scope" = 'category', "pin_until" = $2, "version" = "version" + 1, "updated_at" = $3 WHERE "id" = $1`,
          [topic.id, effectiveUntil, now],
        );
      } else if (params.action === "unpin") {
        await client.query(
          `UPDATE "topics" SET "pin_scope" = NULL, "pin_until" = NULL, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
          [topic.id, now],
        );
      } else if (params.action === "feature") {
        const featRes = await client.query<{ author_id: string; title: string }>(
          `UPDATE "topics"
           SET "featured" = true, "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = $1
           RETURNING "author_id"::text, "title"`,
          [topic.id, now],
        );
        const featTopic = featRes.rows[0];
        if (featTopic && featTopic.author_id !== params.actor.id) {
          await enqueueNotification(
            {
              recipientId: featTopic.author_id,
              actorId: params.actor.id ?? undefined,
              eventKey: `topic:featured:${topic.id}`,
              kind: "featured",
              target: {
                topicId: topic.id,
                title: featTopic.title,
                link: `/t/${topic.id}`,
              },
            },
            client,
          );
          await enqueueDomainMailJob({
            client,
            userId: featTopic.author_id,
            template: "notification_featured",
            eventKey: `mail:notification_featured:${topic.id}`,
            variables: {
              id: topic.id,
              title: featTopic.title,
            },
          });
        }
      } else if (params.action === "unfeature") {
        await client.query(
          `UPDATE "topics" SET "featured" = false, "version" = "version" + 1, "updated_at" = $2 WHERE "id" = $1`,
          [topic.id, now],
        );
      } else {
        throw new AppError("VALIDATION_ERROR", { message: `主题不支持动作 ${params.action}` });
      }

      await client.query(
        `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
        [params.actor.id!, `topic.${params.action}`, `topic:${topic.id}`, reason, JSON.stringify({ action: params.action }), params.requestId],
      );

      // 审核/驳回/隐藏主题时同步关闭对应的待审/风控案件，避免滞留队列引发重复审核冲突
      if (params.action === "approve" || params.action === "reject" || params.action === "hide") {
        await client.query(
          `UPDATE "cases"
           SET "status" = 'resolved',
               "decision" = $2,
               "reason" = $3,
               "assignee_id" = $4,
               "lease_until" = NULL,
               "decided_at" = COALESCE("decided_at", $5),
               "version" = "version" + 1,
               "updated_at" = $5
           WHERE "kind" IN ('risk_topic', 'turnstile_topic')
             AND "resource_id" = $1
             AND "status" IN ('open', 'claimed')`,
          [topic.id, params.action, reason, params.actor.id!, now],
        );
      }

      await client.query("COMMIT");
      items.push({ id, ok: true, status: "succeeded" });
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const code = err instanceof AppError ? err.code : "INTERNAL_ERROR";
      const message = err instanceof AppError ? err.message : "操作失败";
      if (params.ids.length === 1) {
        throw err;
      }
      items.push({ id, ok: false, status: "failed", code, message: message.slice(0, 200) });
    } finally {
      client.release();
    }
  }

  return { items };
}

/**
 * 读取审核队列（支持按分类 slug、状态、页码筛选）。
 */
export async function listModerationQueue(params: {
  actor: AuthActor;
  categorySlug?: string;
  status?: string;
  page?: number;
  pageSize?: number;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const db = getAppPool();

  // 检查基础访问权（admin/owner 或持有效辖区版主）
  const access = await authorize(params.actor, "mod:access", {}, { now, client: db });
  if (!access.allowed) {
    throw new AppError(access.code ?? "FORBIDDEN", { message: access.reason });
  }

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const values: unknown[] = [];

  if (access.identity === "moderator") {
    const scopeRes = await db.query<{ category_id: string }>(
      `SELECT "category_id"::text FROM "moderator_scopes"
       WHERE "user_id" = $1 AND "state" = 'active' AND "starts_at" <= $2 AND "ends_at" > $2`,
      [params.actor.id!, now],
    );
    const catIds = scopeRes.rows.map((r) => r.category_id);
    if (catIds.length === 0) {
      return { items: [], page, pageSize, hasMore: false, total: 0 };
    }
    values.push(catIds);
    conditions.push(`c."category_id" = ANY($${values.length}::bigint[])`);
  }

  if (params.categorySlug) {
    values.push(params.categorySlug);
    conditions.push(`cat."slug" = $${values.length}`);
  }

  if (params.status === "open" || params.status === "reported") {
    conditions.push(`c."status" IN ('open', 'claimed')`);
  } else if (params.status) {
    values.push(params.status);
    conditions.push(`c."status" = $${values.length}`);
  } else {
    conditions.push(`c."status" IN ('open', 'claimed', 'appealed')`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt
     FROM "cases" c
     LEFT JOIN "categories" cat ON cat."id" = c."category_id"
     ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const listValues = [...values, pageSize, offset];
  const res = await db.query<{
    id: string;
    kind: string;
    resource_id: string;
    category_id: string | null;
    category_slug: string | null;
    category_name: string | null;
    status: CaseStatus;
    priority: number;
    assignee_id: string | null;
    lease_until: Date | null;
    report_count: string;
    created_at: Date;
    version: string;
    work_version_label: string | null;
    work_id: string | null;
    work_topic_id: string | null;
  }>(
    `SELECT
       c."id"::text,
       c."kind",
       c."resource_id"::text,
       c."category_id"::text,
       cat."slug" AS category_slug,
       cat."name" AS category_name,
       c."status",
       c."priority",
       c."assignee_id"::text,
       c."lease_until",
       (SELECT count(*)::text FROM "reports" r WHERE r."case_id" = c."id") AS report_count,
       c."created_at",
       c."version"::text,
       wv."label" AS work_version_label,
       w."id"::text AS work_id,
       w."topic_id"::text AS work_topic_id
     FROM "cases" c
     LEFT JOIN "categories" cat ON cat."id" = c."category_id"
     LEFT JOIN "work_versions" wv
       ON c."kind" = 'report_work_version' AND wv."id" = c."resource_id"
     LEFT JOIN "works" w
       ON w."id" = wv."work_id"
     ${whereSql}
     ORDER BY c."priority" DESC, c."created_at" ASC, c."id" ASC
     LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      resourceId: r.resource_id,
      categoryId: r.category_id,
      categorySlug: r.category_slug,
      categoryName: r.category_name,
      status: r.status,
      priority: r.priority,
      assigneeId: r.assignee_id,
      leaseUntil: r.lease_until ? r.lease_until.toISOString() : null,
      reportCount: Number(r.report_count),
      createdAt: r.created_at.toISOString(),
      version: Number(r.version),
      ...(r.work_version_label ? { workVersionLabel: r.work_version_label } : {}),
      ...(r.work_id ? { workId: r.work_id } : {}),
      ...(r.work_topic_id ? { topicId: r.work_topic_id } : {}),
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 案件详情（不含举报人身份信息，标明当前操作者是否触发回避）。
 */
export async function getCaseDetail(params: {
  actor: AuthActor;
  caseId: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const db = getAppPool();

  const cRes = await db.query<{
    id: string;
    kind: string;
    resource_id: string;
    category_id: string | null;
    assignee_id: string | null;
    lease_until: Date | null;
    status: CaseStatus;
    priority: number;
    decision: string | null;
    reason: string | null;
    decided_at: Date | null;
    version: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT "id"::text, "kind", "resource_id"::text, "category_id"::text,
            "assignee_id"::text, "lease_until", "status", "priority",
            "decision", "reason", "decided_at", "version"::text, "created_at", "updated_at"
     FROM "cases" WHERE "id" = $1`,
    [params.caseId],
  );
  const c = cRes.rows[0];
  if (!c) {
    throw new AppError("NOT_FOUND", { message: "案件不存在" });
  }

  const conflictCtx = await resolveCaseConflictContext(
    db,
    {
      id: c.id,
      kind: c.kind,
      resourceId: c.resource_id,
      categoryId: c.category_id,
      assigneeId: c.assignee_id,
      decidedAt: c.decided_at,
    },
    { includeOriginalDecider: c.status === "appealed" },
  );

  // 校验权限：版主只能看自己辖区内的案件；管理员/所有者看全站
  const access = await authorize(
    params.actor,
    conflictCtx.categoryId ? "mod:access" : "admin:access",
    { categoryId: conflictCtx.categoryId },
    { now, client: db },
  );
  if (!access.allowed) {
    throw new AppError("NOT_FOUND", { message: "案件不存在或无权查看" });
  }

  const repStats = await db.query<{
    total: string;
    eligible: string;
    reasons: string[];
  }>(
    `SELECT
       count(*)::text AS total,
       count(*) FILTER (WHERE "eligible" = true)::text AS eligible,
       COALESCE(array_agg(DISTINCT "reason"), ARRAY[]::text[]) AS reasons
     FROM "reports" WHERE "case_id" = $1`,
    [c.id],
  );

  const conflictReason = detectConflictOfInterest(
    params.actor,
    conflictContextToAuthResource(conflictCtx),
  );

  return {
    id: c.id,
    kind: c.kind,
    resourceId: c.resource_id,
    targetType: conflictCtx.targetType,
    topicId: conflictCtx.topicId,
    topicTitle: conflictCtx.topicTitle,
    commentFloor: conflictCtx.commentFloor,
    workId: conflictCtx.workId,
    workVersionLabel: conflictCtx.workVersionLabel,
    categoryId: conflictCtx.categoryId,
    assigneeId: c.assignee_id,
    leaseUntil: c.lease_until ? c.lease_until.toISOString() : null,
    status: c.status,
    priority: c.priority,
    decision: c.decision,
    reason: c.reason,
    decidedAt: c.decided_at ? c.decided_at.toISOString() : null,
    version: Number(c.version),
    createdAt: c.created_at.toISOString(),
    updatedAt: c.updated_at.toISOString(),
    reportSummary: {
      totalCount: Number(repStats.rows[0]?.total ?? 0),
      eligibleCount: Number(repStats.rows[0]?.eligible ?? 0),
      reasons: repStats.rows[0]?.reasons ?? [],
    },
    needsRecusal: Boolean(conflictReason),
    recusalReason: conflictReason,
  };
}

/**
 * 公开脱敏裁决日志（/ruling）：不含举报人、私密内容或可识别线索。
 */
export async function listPublicRulings(params: { page?: number; pageSize?: number } = {}) {
  const db = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "rulings" WHERE "status" = 'published'`,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const res = await db.query<{
    id: string;
    case_id: string;
    kind: string;
    decision: string | null;
    public_summary: string;
    published_at: Date | null;
  }>(
    `SELECT
       r."id"::text,
       r."case_id"::text,
       c."kind",
       c."decision",
       r."public_summary",
       r."published_at"
     FROM "rulings" r
     INNER JOIN "cases" c ON c."id" = r."case_id"
     WHERE r."status" = 'published'
     ORDER BY r."published_at" DESC NULLS LAST, r."id" DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      kind: r.kind,
      decision: r.decision,
      publicSummary: r.public_summary,
      day: r.published_at ? r.published_at.toISOString().slice(0, 10) : null,
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}
