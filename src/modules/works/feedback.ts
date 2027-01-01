import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { buildWorkVersionHref } from "@/lib/work-version-link";
import type { AuthActor } from "@/modules/identity/authorize";
import { enqueueNotification } from "@/modules/notifications/service";
import { getWorksFeatures } from "./service";

export type WorkFeedbackAuthorState = "adopted" | "planned" | "deferred";
export type WorkRetestResult = "improved" | "still_broken";

function feedbackStateLabel(state: WorkFeedbackAuthorState): string {
  switch (state) {
    case "adopted":
      return "已采纳";
    case "planned":
      return "已列入计划";
    case "deferred":
      return "暂缓处理";
  }
}

/**
 * 作品作者对同作品下可见评论标记「已采纳 / 计划中 / 暂缓」（POST /api/comments/[id]/feedback）。
 * - 仅原主题作者可操作（严禁绕过删除/锁帖/停用状态）
 * - 站内通知严格不含任何原始体验输入，按幂等键防重复提醒
 */
export async function decideWorkFeedback(params: {
  commentId: string;
  actor: AuthActor;
  state: WorkFeedbackAuthorState;
  note: string;
  originVersionId?: string | null;
  now?: Date;
}): Promise<{
  id: string;
  workId: string;
  commentId: string;
  originVersionId: string | null;
  authorState: WorkFeedbackAuthorState;
  authorNote: string;
  revision: number;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const safeNote = params.note.trim().slice(0, 300);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works) {
      throw new AppError("FORBIDDEN", { message: "作品功能当前未开启" });
    }

    const cRes = await client.query<{
      comment_id: string;
      comment_author_id: string;
      comment_status: string;
      comment_floor: string | null;
      topic_id: string;
      topic_title: string;
      topic_author_id: string;
      topic_status: string;
      work_id: string;
      work_display_status: string;
      work_current_version_id: string | null;
      exp_version_id: string | null;
    }>(
      `SELECT
         c."id"::text AS comment_id,
         c."author_id"::text AS comment_author_id,
         c."status" AS comment_status,
         c."floor"::text AS comment_floor,
         t."id"::text AS topic_id,
         t."title" AS topic_title,
         t."author_id"::text AS topic_author_id,
         t."status" AS topic_status,
         w."id"::text AS work_id,
         w."display_status" AS work_display_status,
         w."current_version_id"::text AS work_current_version_id,
         ce."work_version_id"::text AS exp_version_id
       FROM "comments" c
       INNER JOIN "topics" t ON t."id" = c."topic_id"
       INNER JOIN "works" w ON w."topic_id" = t."id"
       LEFT JOIN "comment_experiences" ce ON ce."comment_id" = c."id"
       WHERE c."id" = $1
       FOR UPDATE OF w`,
      [params.commentId],
    );

    const row = cRes.rows[0];
    if (!row) {
      throw new AppError("NOT_FOUND", { message: "目标评论或其关联作品不存在" });
    }
    if (row.topic_author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅作品作者本人可标记建议采纳状态" });
    }
    if (row.comment_status !== "published") {
      throw new AppError("NOT_FOUND", { message: "仅对公开可见的评论可操作建议状态" });
    }
    if (row.topic_status !== "published") {
      throw new AppError("FORBIDDEN", { message: "主题已锁定或不可操作，不能标记建议" });
    }
    if (row.work_display_status === "disabled" || row.work_display_status === "hidden") {
      throw new AppError("FORBIDDEN", { message: "该作品已停用或隐藏，暂不可操作反馈状态" });
    }

    // 确定建议来源版本：优先评论体验关联版本，其次显式传入且归属本作品的版本，再次作品当前版本
    let originVersionId: string | null = row.exp_version_id ?? null;
    if (!originVersionId && params.originVersionId) {
      const vCheck = await client.query<{ id: string }>(
        `SELECT "id"::text
         FROM "work_versions"
         WHERE "id" = $1 AND "work_id" = $2`,
        [params.originVersionId, row.work_id],
      );
      if (!vCheck.rows[0]) {
        throw new AppError("VALIDATION_ERROR", { message: "指定的来源版本不属于当前作品" });
      }
      originVersionId = vCheck.rows[0].id;
    }
    if (!originVersionId) {
      originVersionId = row.work_current_version_id;
    }

    const upsertRes = await client.query<{ id: string; revision: string }>(
      `INSERT INTO "work_feedbacks"
         ("work_id", "comment_id", "origin_version_id", "author_state", "author_note",
          "decided_by", "revision", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)
       ON CONFLICT ("work_id", "comment_id") DO UPDATE
         SET "author_state" = EXCLUDED."author_state",
             "author_note" = EXCLUDED."author_note",
             "origin_version_id" = COALESCE("work_feedbacks"."origin_version_id", EXCLUDED."origin_version_id"),
             "decided_by" = EXCLUDED."decided_by",
             "revision" = "work_feedbacks"."revision" + 1,
             "version" = "work_feedbacks"."version" + 1,
             "updated_at" = EXCLUDED."updated_at"
       RETURNING "id"::text, "revision"::text`,
      [row.work_id, row.comment_id, originVersionId, params.state, safeNote, params.actor.id, now],
    );

    const feedbackId = upsertRes.rows[0]!.id;
    const revision = Number(upsertRes.rows[0]!.revision);

    // 幂等站内通知原评论作者（不含任何原始体验输入）
    if (row.comment_author_id !== params.actor.id) {
      const floor = row.comment_floor ? Number(row.comment_floor) : undefined;
      await enqueueNotification(
        {
          recipientId: row.comment_author_id,
          actorId: params.actor.id,
          eventKey: `work:feedback:${row.work_id}:${feedbackId}:${params.state}:r${revision}`,
          kind: "reply",
          target: {
            topicId: row.topic_id,
            commentId: row.comment_id,
            floor,
            actorId: params.actor.id,
            title: row.topic_title,
            excerpt: `作者将你的建议标记为「${feedbackStateLabel(params.state)}」`,
            link: floor ? `/t/${row.topic_id}#floor-${floor}` : `/t/${row.topic_id}`,
          },
        },
        client,
      );
    }

    await client.query("COMMIT");
    return {
      id: feedbackId,
      workId: row.work_id,
      commentId: row.comment_id,
      originVersionId,
      authorState: params.state,
      authorNote: safeNote,
      revision,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 原建议反馈者针对已发布且关联的确切版本提交复测评价（improved / still_broken）。
 * POST /api/work-versions/[id]/retests
 */
export async function submitWorkVersionRetest(params: {
  versionId: string;
  feedbackId: string;
  actor: AuthActor;
  result: WorkRetestResult;
  note: string;
  now?: Date;
}): Promise<{
  feedbackReleaseId: string;
  feedbackId: string;
  workVersionId: string;
  reviewerResult: WorkRetestResult;
  reviewerNote: string;
  reviewedAt: string;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const safeNote = params.note.trim().slice(0, 300);
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works) {
      throw new AppError("FORBIDDEN", { message: "作品功能当前未开启" });
    }

    const res = await client.query<{
      release_id: string;
      feedback_id: string;
      work_id: string;
      work_version_id: string;
      version_label: string;
      version_review_state: string;
      version_published_at: Date | null;
      comment_id: string;
      comment_author_id: string;
      comment_status: string;
      topic_id: string;
      topic_title: string;
      topic_author_id: string;
      topic_status: string;
      work_display_status: string;
    }>(
      `SELECT
         fr."id"::text AS release_id,
         fr."feedback_id"::text AS feedback_id,
         wf."work_id"::text AS work_id,
         fr."work_version_id"::text AS work_version_id,
         wv."label" AS version_label,
         wv."review_state" AS version_review_state,
         wv."published_at" AS version_published_at,
         c."id"::text AS comment_id,
         c."author_id"::text AS comment_author_id,
         c."status" AS comment_status,
         t."id"::text AS topic_id,
         t."title" AS topic_title,
         t."author_id"::text AS topic_author_id,
         t."status" AS topic_status,
         w."display_status" AS work_display_status
       FROM "feedback_releases" fr
       INNER JOIN "work_feedbacks" wf ON wf."id" = fr."feedback_id"
       INNER JOIN "work_versions" wv ON wv."id" = fr."work_version_id"
       INNER JOIN "works" w ON w."id" = wf."work_id"
       INNER JOIN "comments" c ON c."id" = wf."comment_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE fr."feedback_id" = $1 AND fr."work_version_id" = $2
       FOR UPDATE OF fr`,
      [params.feedbackId, params.versionId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError("NOT_FOUND", {
        message: "该建议未关联到此作品版本，无法提交复测评价",
      });
    }

    if (row.comment_author_id !== params.actor.id) {
      throw new AppError("FORBIDDEN", {
        message: "仅提出该建议的原评论作者本人可提交复测评价",
      });
    }

    if (row.comment_status !== "published" || (row.topic_status !== "published" && row.topic_status !== "locked")) {
      throw new AppError("FORBIDDEN", { message: "原评论或主题不可见，无法提交复测评价" });
    }

    if (row.version_review_state !== "approved" || !row.version_published_at) {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅已通过审核并正式发布的版本可提交复测评价",
      });
    }

    if (row.work_display_status === "disabled" || row.work_display_status === "hidden") {
      throw new AppError("FORBIDDEN", { message: "该作品已停用或隐藏" });
    }

    await client.query(
      `UPDATE "feedback_releases"
       SET "reviewer_result" = $2,
           "reviewer_note" = $3,
           "reviewed_at" = $4,
           "reviewed_by" = $5,
           "version" = "version" + 1,
           "updated_at" = $4
       WHERE "id" = $1`,
      [row.release_id, params.result, safeNote, now, params.actor.id],
    );

    // 通知作品作者收到原反馈者复测结果（不含原始体验输入）
    if (row.topic_author_id !== params.actor.id) {
      const label = params.result === "improved" ? "已有改善" : "问题仍在（待继续跟进）";
      await enqueueNotification(
        {
          recipientId: row.topic_author_id,
          actorId: params.actor.id,
          eventKey: `work:retest:${row.work_id}:${row.work_version_id}:${row.feedback_id}:${params.result}`,
          kind: "reply",
          target: {
            topicId: row.topic_id,
            actorId: params.actor.id,
            title: row.topic_title,
            excerpt: `原反馈者针对版本 ${row.version_label} 提交复测结果：${label}`,
            link: buildWorkVersionHref(row.topic_id, { versionId: row.work_version_id }),
          },
        },
        client,
      );
    }

    await client.query("COMMIT");
    return {
      feedbackReleaseId: row.release_id,
      feedbackId: row.feedback_id,
      workVersionId: row.work_version_id,
      reviewerResult: params.result,
      reviewerNote: safeNote,
      reviewedAt: now.toISOString(),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface WorkFeedbackTimelineItem {
  id: string;
  commentId: string;
  originVersionId: string | null;
  authorState: WorkFeedbackAuthorState;
  authorNote: string;
  releases: Array<{
    workVersionId: string;
    versionLabel: string;
    publishedAt: string;
    releaseNote: string;
    reviewerResult: WorkRetestResult | null;
    reviewerNote: string | null;
    reviewedAt: string | null;
  }>;
}

/**
 * 读取某作品下全部建议及已发布版本的更新/复测时间线（仅包含已正式发布版本，未发布不显示「已更新」）。
 */
export async function listWorkFeedbackTimelines(workId: string): Promise<WorkFeedbackTimelineItem[]> {
  const pool = getAppPool();
  const [fbRes, relRes] = await Promise.all([
    pool.query<{
      id: string;
      comment_id: string;
      origin_version_id: string | null;
      author_state: WorkFeedbackAuthorState;
      author_note: string;
    }>(
      `SELECT wf."id"::text, wf."comment_id"::text, wf."origin_version_id"::text,
              wf."author_state", wf."author_note"
       FROM "work_feedbacks" wf
       INNER JOIN "comments" c ON c."id" = wf."comment_id"
       WHERE wf."work_id" = $1 AND c."status" = 'published'
       ORDER BY wf."updated_at" DESC, wf."id" DESC`,
      [workId],
    ),
    pool.query<{
      feedback_id: string;
      work_version_id: string;
      version_label: string;
      published_at: Date;
      release_note: string;
      reviewer_result: WorkRetestResult | null;
      reviewer_note: string | null;
      reviewed_at: Date | null;
    }>(
      `SELECT
         fr."feedback_id"::text,
         fr."work_version_id"::text,
         wv."label" AS version_label,
         wv."published_at",
         fr."release_note",
         fr."reviewer_result",
         fr."reviewer_note",
         fr."reviewed_at"
       FROM "feedback_releases" fr
       INNER JOIN "work_feedbacks" wf ON wf."id" = fr."feedback_id"
       INNER JOIN "work_versions" wv ON wv."id" = fr."work_version_id"
       WHERE wf."work_id" = $1
         AND wv."review_state" = 'approved'
         AND wv."published_at" IS NOT NULL
       ORDER BY wv."published_at" ASC, fr."id" ASC`,
      [workId],
    ),
  ]);

  const relByFeedback = new Map<string, WorkFeedbackTimelineItem["releases"]>();
  for (const r of relRes.rows) {
    const arr = relByFeedback.get(r.feedback_id) ?? [];
    arr.push({
      workVersionId: r.work_version_id,
      versionLabel: r.version_label,
      publishedAt: r.published_at.toISOString(),
      releaseNote: r.release_note,
      reviewerResult: r.reviewer_result,
      reviewerNote: r.reviewer_note,
      reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    });
    relByFeedback.set(r.feedback_id, arr);
  }

  return fbRes.rows.map((fb) => ({
    id: fb.id,
    commentId: fb.comment_id,
    originVersionId: fb.origin_version_id,
    authorState: fb.author_state,
    authorNote: fb.author_note,
    releases: relByFeedback.get(fb.id) ?? [],
  }));
}
