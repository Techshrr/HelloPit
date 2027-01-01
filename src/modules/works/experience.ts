import type { PoolClient } from "pg";
import type {
  CommentExperienceInput,
  ControlledModuleKey,
  WorkDelivery,
} from "@/contracts/works";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "@/modules/identity/session";
import { recomputeCommentExperience, type RecomputedExperienceResult } from "./modules-registry";
import { getWorksFeatures } from "./service";

/**
 * 在回复（createComment）事务内校验并持久化结构化体验摘要。
 * 严格遵循：
 * - 验证版本归属当前主题且已审核公开
 * - 服务端确定性重算摘要（不信任客户端成绩或任意原文）
 * - 强制标记 self_reported = true
 * - 绝不触发任何成长值、积分或抽奖副作用
 */
export async function validateAndInsertCommentExperience(
  client: PoolClient | DbQueryable,
  params: {
    commentId: string;
    topicId: string;
    experience: CommentExperienceInput | unknown;
    now?: Date;
  },
): Promise<{
  id: string;
  commentId: string;
  workId: string;
  workVersionId: string;
  result: RecomputedExperienceResult;
}> {
  const now = params.now ?? new Date();
  const features = await getWorksFeatures({ client });
  if (!features.works) {
    throw new AppError("FORBIDDEN", {
      message: "作品功能当前未开启，无法附加作品体验引用",
    });
  }

  const rawVersionId =
    params.experience &&
    typeof params.experience === "object" &&
    "versionId" in params.experience &&
    typeof (params.experience as { versionId?: unknown }).versionId === "string"
      ? (params.experience as { versionId: string }).versionId
      : null;

  if (!rawVersionId || !/^[1-9][0-9]*$/.test(rawVersionId)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "体验引用缺少合法的作品版本标识",
    });
  }

  const vRes = await client.query<{
    version_id: string;
    work_id: string;
    label: string;
    delivery: WorkDelivery;
    module_key: ControlledModuleKey | null;
    manifest: Record<string, unknown>;
    review_state: string;
    published_at: Date | null;
    work_display_status: string;
  }>(
    `SELECT
       v."id"::text AS version_id,
       w."id"::text AS work_id,
       v."label",
       v."delivery",
       v."module_key",
       v."manifest",
       v."review_state",
       v."published_at",
       w."display_status" AS work_display_status
     FROM "work_versions" v
     INNER JOIN "works" w ON w."id" = v."work_id"
     WHERE v."id" = $1 AND w."topic_id" = $2
     LIMIT 1`,
    [rawVersionId, params.topicId],
  );

  const ver = vRes.rows[0];
  if (!ver) {
    throw new AppError("VALIDATION_ERROR", {
      message: "引用的作品版本不存在或不属于当前主题",
    });
  }

  if (
    ver.review_state !== "approved" ||
    !ver.published_at ||
    ver.work_display_status === "draft" ||
    ver.work_display_status === "disabled" ||
    ver.work_display_status === "hidden"
  ) {
    throw new AppError("FORBIDDEN", {
      message: "只能引用已审核发布的可见作品版本",
    });
  }

  const recomputed = recomputeCommentExperience(params.experience, {
    versionId: ver.version_id,
    label: ver.label,
    delivery: ver.delivery,
    moduleKey: ver.module_key,
    manifest: ver.manifest ?? {},
  });

  const ins = await client.query<{ id: string }>(
    `INSERT INTO "comment_experiences"
       ("comment_id", "work_id", "work_version_id", "schema_version", "kind",
        "summary_text", "values", "self_reported", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, true, $8, $8)
     RETURNING "id"::text`,
    [
      params.commentId,
      ver.work_id,
      ver.version_id,
      recomputed.schemaVersion,
      recomputed.kind,
      recomputed.summaryText,
      JSON.stringify(recomputed.values),
      now,
    ],
  );

  return {
    id: ins.rows[0]!.id,
    commentId: params.commentId,
    workId: ver.work_id,
    workVersionId: ver.version_id,
    result: recomputed,
  };
}

export interface CommentExperienceView {
  commentId: string;
  workId: string;
  workVersionId: string;
  versionLabel: string;
  schemaVersion: number;
  kind: string;
  summaryText: string;
  values: Record<string, unknown>;
  selfReported: true;
}

/**
 * 批量读取多条评论附带的结构化体验摘要（供帖子详情页一次查询避免 N+1）。
 */
export async function listExperiencesForComments(
  commentIds: readonly string[],
  db: DbQueryable = getAppPool(),
): Promise<Map<string, CommentExperienceView>> {
  const result = new Map<string, CommentExperienceView>();
  const uniqueIds = Array.from(new Set(commentIds)).filter((id) => /^[1-9][0-9]*$/.test(id));
  if (uniqueIds.length === 0) return result;

  const res = await db.query<{
    comment_id: string;
    work_id: string;
    work_version_id: string;
    version_label: string;
    schema_version: number;
    kind: string;
    summary_text: string;
    values: Record<string, unknown>;
    self_reported: boolean;
  }>(
    `SELECT
       ce."comment_id"::text,
       ce."work_id"::text,
       ce."work_version_id"::text,
       wv."label" AS version_label,
       ce."schema_version",
       ce."kind",
       ce."summary_text",
       ce."values",
       ce."self_reported"
     FROM "comment_experiences" ce
     INNER JOIN "work_versions" wv ON wv."id" = ce."work_version_id"
     WHERE ce."comment_id" = ANY($1::bigint[])`,
    [uniqueIds],
  );

  for (const row of res.rows) {
    result.set(row.comment_id, {
      commentId: row.comment_id,
      workId: row.work_id,
      workVersionId: row.work_version_id,
      versionLabel: row.version_label,
      schemaVersion: row.schema_version,
      kind: row.kind,
      summaryText: row.summary_text,
      values: row.values ?? {},
      selfReported: true,
    });
  }

  return result;
}
