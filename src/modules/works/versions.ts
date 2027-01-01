import type { Pool, PoolClient } from "pg";
import type {
  ControlledModuleKey,
  TopicWorkDraftInput,
  WorkDelivery,
  WorkDisplayStatus,
  WorkReviewState,
} from "@/contracts/works";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { writeAdminAudit } from "@/modules/admin/guard";
import { authorizeSync, type AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { validateInteractiveDemoGraph } from "./demo-validator";
import {
  computeExternalExpiryDate,
  evaluateExternalWorkUrl,
} from "./external-guard";
import { assertWorkMediaPassedTechnicalScan } from "./media-security";
import {
  getControlledModule,
  validateControlledModuleManifest,
} from "./modules-registry";
import {
  evaluateWorkReviewPermission,
  getWorksFeatures,
  hasModeratorCategoryReviewScope,
  isModuleControlDisabled,
  validateVersionMediaAssetsInTx,
} from "./service";

interface NormalizedVersionPayload {
  delivery: WorkDelivery;
  moduleKey: ControlledModuleKey | null;
  externalUrl: string | null;
  externalHostAscii: string | null;
  externalRequiresLogin: boolean;
  manifest: Record<string, unknown>;
  mediaAssetIds: string[];
  coverAssetId: string | null;
  privacyNote: string;
  runtimeNote: string;
}

/**
 * 统一校验并规整版本交付方式、受控模块参数、无代码演示 DAG、外部 HTTPS 链接及图片归属。
 */
async function validateAndNormalizeVersionPayload(
  client: PoolClient | DbQueryable,
  params: {
    ownerId: string;
    workId?: string | null;
    delivery: WorkDelivery;
    moduleKey?: ControlledModuleKey | null;
    externalUrl?: string | null;
    externalRequiresLogin?: boolean;
    manifest?: Record<string, unknown>;
    coverAssetId?: string | null;
    mediaAssetIds?: readonly string[];
    privacyNote?: string;
    runtimeNote?: string;
    appUrl?: string;
    requireTechnicalPass?: boolean;
    now: Date;
  },
): Promise<NormalizedVersionPayload> {
  let moduleKey: ControlledModuleKey | null = null;
  let externalUrl: string | null = null;
  let externalHostAscii: string | null = null;
  let manifest: Record<string, unknown> = {};
  let privacyNote = (params.privacyNote ?? "").trim();
  let runtimeNote = (params.runtimeNote ?? "").trim();
  const extraAssetIds: string[] = [];

  if (params.delivery === "local_module" || params.delivery === "rule_demo") {
    if (!params.moduleKey) {
      throw new AppError("VALIDATION_ERROR", {
        message: "站内受控模块模式必须指定白名单 moduleKey",
      });
    }
    const modDef = getControlledModule(params.moduleKey);
    if (!modDef) {
      throw new AppError("VALIDATION_ERROR", {
        message: `未授权的受控模块标识：${params.moduleKey}`,
      });
    }
    const ctrl = await isModuleControlDisabled(client, "module", modDef.key);
    if (ctrl.disabled) {
      throw new AppError("FORBIDDEN", {
        message: `受控模块 ${modDef.displayName} 当前已被停用：${ctrl.reason ?? "维护中"}`,
      });
    }
    moduleKey = modDef.key;
    manifest = validateControlledModuleManifest(modDef.key, params.manifest);
    if (!privacyNote) privacyNote = modDef.privacyNote;
    if (!runtimeNote) runtimeNote = modDef.runtimeNote;
  } else if (params.delivery === "interactive_demo") {
    const graph = validateInteractiveDemoGraph(params.manifest);
    manifest = graph.manifest as unknown as Record<string, unknown>;
    extraAssetIds.push(...graph.referencedImageAssetIds);
    if (!privacyNote) {
      privacyNote = "本地无代码图文互动演示，不收集口令、表单、支付或真实个人信息。";
    }
    if (!runtimeNote) {
      runtimeNote = "纯本地步骤切换，无外部请求与动态脚本。";
    }
  } else if (params.delivery === "external_web") {
    if (!params.externalUrl?.trim()) {
      throw new AppError("VALIDATION_ERROR", {
        message: "外部网站模式必须填写标准 HTTPS 入口地址",
      });
    }
    const ext = await evaluateExternalWorkUrl(client, {
      rawUrl: params.externalUrl,
      appUrl: params.appUrl,
      enforceExpiry: false,
      now: params.now,
    });
    if (!ext.allowed || !ext.normalizedUrl || !ext.hostAscii) {
      throw new AppError("OUTBOUND_BLOCKED", {
        message: ext.reason,
        details: { reasonCode: ext.reasonCode },
      });
    }
    externalUrl = ext.normalizedUrl;
    externalHostAscii = ext.hostAscii;
    manifest =
      params.manifest && typeof params.manifest === "object"
        ? { schemaVersion: 1, ...(typeof params.manifest.note === "string" ? { note: params.manifest.note.slice(0, 240) } : {}) }
        : { schemaVersion: 1 };
    if (!privacyNote) {
      privacyNote = "点击入口将离开本站访问外部网站，请留意目标站点的隐私与账号要求。";
    }
    if (!runtimeNote) {
      runtimeNote = "外部网站独立运行，本站不内嵌、不抓取目标内容。";
    }
  } else {
    // prerecorded / intro_only
    manifest =
      params.manifest && typeof params.manifest === "object"
        ? { schemaVersion: 1, ...(typeof params.manifest.note === "string" ? { note: params.manifest.note.slice(0, 240) } : {}) }
        : { schemaVersion: 1 };
  }

  const combinedMediaIds = Array.from(
    new Set([...(params.mediaAssetIds ?? []), ...extraAssetIds]),
  );

  const mediaValidation = await validateVersionMediaAssetsInTx(client, {
    ownerId: params.ownerId,
    workId: params.workId,
    coverAssetId: params.coverAssetId ?? null,
    mediaAssetIds: combinedMediaIds,
    requireTechnicalPass: params.requireTechnicalPass,
  });

  return {
    delivery: params.delivery,
    moduleKey,
    externalUrl,
    externalHostAscii,
    externalRequiresLogin: Boolean(params.externalRequiresLogin),
    manifest,
    mediaAssetIds: mediaValidation.uniqueAssetIds,
    coverAssetId: params.coverAssetId ?? null,
    privacyNote,
    runtimeNote,
  };
}

/**
 * 在发帖（createTopic）事务内创建关联作品草稿及首个版本草稿。
 * 供主控在 src/modules/community/topics.ts 事务中直接调用。
 */
export async function createWorkDraftForTopic(
  txOrClient: PoolClient | DbQueryable,
  params: {
    topicId: string;
    actorId: string;
    draft: TopicWorkDraftInput;
    appUrl?: string;
    now?: Date;
  },
): Promise<{
  workId: string;
  versionId: string;
  displayStatus: "draft";
  reviewState: "draft";
}> {
  const now = params.now ?? new Date();
  const features = await getWorksFeatures({ client: txOrClient });
  if (!features.works || !features.workSubmissions) {
    throw new AppError("FORBIDDEN", {
      message: "当前站点未开启作品投稿功能",
    });
  }

  const normalized = await validateAndNormalizeVersionPayload(txOrClient, {
    ownerId: params.actorId,
    workId: null,
    delivery: params.draft.delivery,
    moduleKey: params.draft.moduleKey ?? null,
    externalUrl: params.draft.externalUrl ?? null,
    externalRequiresLogin: params.draft.externalRequiresLogin ?? false,
    manifest: params.draft.manifest as Record<string, unknown> | undefined,
    coverAssetId: params.draft.coverAssetId ?? null,
    mediaAssetIds: params.draft.mediaAssetIds ?? [],
    privacyNote: params.draft.privacyNote,
    runtimeNote: params.draft.runtimeNote,
    appUrl: params.appUrl,
    requireTechnicalPass: false,
    now,
  });

  const wIns = await txOrClient.query<{ id: string }>(
    `INSERT INTO "works"
       ("topic_id", "kind", "current_version_id", "display_status", "featured", "revision", "created_at", "updated_at")
     VALUES ($1, $2, NULL, 'draft', false, 1, $3, $3)
     RETURNING "id"::text`,
    [params.topicId, params.draft.kind, now],
  );
  const workId = wIns.rows[0]!.id;

  const vIns = await txOrClient.query<{ id: string }>(
    `INSERT INTO "work_versions"
       ("work_id", "label", "tagline", "change_note", "ask", "privacy_note", "runtime_note",
        "delivery", "module_key", "external_url", "external_host_ascii", "external_requires_login",
        "external_reputation_status", "manifest", "media_asset_ids", "cover_asset_id", "cover_alt",
        "review_state", "created_by", "rights_confirmed", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'unverified_local_only',
             $13::jsonb, $14::jsonb, $15, $16, 'draft', $17, $18, $19, $19)
     RETURNING "id"::text`,
    [
      workId,
      params.draft.label.trim(),
      params.draft.tagline.trim(),
      (params.draft.changeNote ?? "").trim(),
      (params.draft.ask ?? "").trim(),
      normalized.privacyNote,
      normalized.runtimeNote,
      normalized.delivery,
      normalized.moduleKey,
      normalized.externalUrl,
      normalized.externalHostAscii,
      normalized.externalRequiresLogin,
      JSON.stringify(normalized.manifest),
      JSON.stringify(normalized.mediaAssetIds),
      normalized.coverAssetId,
      (params.draft.coverAlt ?? "").trim(),
      params.actorId,
      Boolean(params.draft.rightsConfirmed),
      now,
    ],
  );
  const versionId = vIns.rows[0]!.id;

  // 将引用的未绑定图片绑定到当前 workId
  if (normalized.mediaAssetIds.length > 0) {
    await txOrClient.query(
      `UPDATE "work_media_assets"
       SET "work_id" = $1, "updated_at" = $3
       WHERE "id" = ANY($2::bigint[]) AND "owner_id" = $4 AND "work_id" IS NULL`,
      [workId, normalized.mediaAssetIds, now, params.actorId],
    );
  }

  return {
    workId,
    versionId,
    displayStatus: "draft",
    reviewState: "draft",
  };
}

/**
 * 作品作者创建新版本草稿（POST /api/works/[id]/versions）。
 * - 仅原主题作者可创建（审核员不得代作者创建）
 * - 作品内 label 唯一
 * - 不替换当前已发布的 current_version_id
 */
export async function createWorkVersion(params: {
  workId: string;
  actor: AuthActor;
  input: {
    label: string;
    tagline: string;
    changeNote: string;
    ask: string;
    privacyNote: string;
    runtimeNote: string;
    delivery: WorkDelivery;
    moduleKey?: ControlledModuleKey | null;
    externalUrl?: string | null;
    externalRequiresLogin?: boolean;
    manifest?: Record<string, unknown>;
    coverAssetId?: string | null;
    coverAlt: string;
    mediaAssetIds: string[];
    feedbackIds: string[];
    rightsConfirmed: boolean;
  };
  appUrl?: string;
  now?: Date;
}): Promise<{
  id: string;
  workId: string;
  label: string;
  reviewState: "draft";
  version: number;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();

  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works || !features.workSubmissions) {
      throw new AppError("FORBIDDEN", { message: "当前站点未开启作品投稿或版本更新" });
    }

    const wRes = await client.query<{
      id: string;
      topic_id: string;
      author_id: string;
      topic_status: string;
      topic_locked: boolean;
      display_status: WorkDisplayStatus;
    }>(
      `SELECT w."id"::text, w."topic_id"::text, t."author_id"::text, t."status" AS topic_status, t."locked" AS topic_locked, w."display_status"
       FROM "works" w
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE w."id" = $1
       FOR UPDATE OF w`,
      [params.workId],
    );
    const work = wRes.rows[0];
    if (!work) {
      throw new AppError("NOT_FOUND", { message: "作品不存在" });
    }
    const authz = authorizeSync(params.actor, "topic:edit", { authorId: work.author_id });
    if (!authz.allowed) {
      if (authz.code === "FORBIDDEN" && work.author_id !== params.actor.id) {
        throw new AppError("FORBIDDEN", { message: "仅作品作者本人可创建新版本草稿" });
      }
      throw new AppError(authz.code ?? "FORBIDDEN", { message: authz.reason });
    }
    if (work.display_status === "disabled" || work.display_status === "hidden") {
      throw new AppError("FORBIDDEN", { message: "该作品当前已停用或隐藏，暂不可创建新版本" });
    }
    if (
      work.topic_locked ||
      work.topic_status === "locked" ||
      work.topic_status === "removed" ||
      work.topic_status === "hidden"
    ) {
      throw new AppError("FORBIDDEN", { message: "原主题已锁定或不可用，无法创建作品新版本" });
    }

    // 校验版本标签在作品内唯一
    const dupRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "work_versions" WHERE "work_id" = $1 AND "label" = $2 LIMIT 1`,
      [work.id, params.input.label.trim()],
    );
    if (dupRes.rows.length > 0) {
      throw new AppError("VERSION_CONFLICT", {
        message: `版本标签「${params.input.label.trim()}」已存在，请使用新的版本号`,
      });
    }

    const normalized = await validateAndNormalizeVersionPayload(client, {
      ownerId: params.actor.id,
      workId: work.id,
      delivery: params.input.delivery,
      moduleKey: params.input.moduleKey ?? null,
      externalUrl: params.input.externalUrl ?? null,
      externalRequiresLogin: params.input.externalRequiresLogin ?? false,
      manifest: params.input.manifest,
      coverAssetId: params.input.coverAssetId ?? null,
      mediaAssetIds: params.input.mediaAssetIds,
      privacyNote: params.input.privacyNote,
      runtimeNote: params.input.runtimeNote,
      appUrl: params.appUrl,
      requireTechnicalPass: false,
      now,
    });

    const vIns = await client.query<{ id: string; version: string }>(
      `INSERT INTO "work_versions"
         ("work_id", "label", "tagline", "change_note", "ask", "privacy_note", "runtime_note",
          "delivery", "module_key", "external_url", "external_host_ascii", "external_requires_login",
          "external_reputation_status", "manifest", "media_asset_ids", "cover_asset_id", "cover_alt",
          "review_state", "created_by", "rights_confirmed", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'unverified_local_only',
               $13::jsonb, $14::jsonb, $15, $16, 'draft', $17, $18, $19, $19)
       RETURNING "id"::text, "version"::text`,
      [
        work.id,
        params.input.label.trim(),
        params.input.tagline.trim(),
        params.input.changeNote.trim(),
        params.input.ask.trim(),
        normalized.privacyNote,
        normalized.runtimeNote,
        normalized.delivery,
        normalized.moduleKey,
        normalized.externalUrl,
        normalized.externalHostAscii,
        normalized.externalRequiresLogin,
        JSON.stringify(normalized.manifest),
        JSON.stringify(normalized.mediaAssetIds),
        normalized.coverAssetId,
        params.input.coverAlt.trim(),
        params.actor.id,
        Boolean(params.input.rightsConfirmed),
        now,
      ],
    );
    const versionId = vIns.rows[0]!.id;

    if (normalized.mediaAssetIds.length > 0) {
      await client.query(
        `UPDATE "work_media_assets"
         SET "work_id" = $1, "updated_at" = $3
         WHERE "id" = ANY($2::bigint[]) AND "owner_id" = $4 AND "work_id" IS NULL`,
        [work.id, normalized.mediaAssetIds, now, params.actor.id],
      );
    }

    // 预绑定同作品下的建议反馈（发布审批通过后才会向反馈者展示「已更新」并发送通知）
    await bindFeedbackIdsToVersionInTx(client, {
      workId: work.id,
      versionId,
      feedbackIds: params.input.feedbackIds,
      releaseNote: params.input.changeNote.trim(),
      now,
    });

    await client.query("COMMIT");
    return {
      id: versionId,
      workId: work.id,
      label: params.input.label.trim(),
      reviewState: "draft",
      version: Number(vIns.rows[0]!.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function bindFeedbackIdsToVersionInTx(
  client: PoolClient,
  params: {
    workId: string;
    versionId: string;
    feedbackIds: readonly string[];
    releaseNote: string;
    now: Date;
  },
): Promise<string[]> {
  const uniqueIds = Array.from(new Set(params.feedbackIds));
  if (uniqueIds.length === 0) return [];

  const fbRes = await client.query<{ id: string }>(
    `SELECT "id"::text
     FROM "work_feedbacks"
     WHERE "work_id" = $1 AND "id" = ANY($2::bigint[])`,
    [params.workId, uniqueIds],
  );
  if (fbRes.rows.length !== uniqueIds.length) {
    throw new AppError("VALIDATION_ERROR", {
      message: "包含不属于当前作品的建议反馈 ID",
    });
  }

  for (const fbId of uniqueIds) {
    await client.query(
      `INSERT INTO "feedback_releases"
         ("feedback_id", "work_version_id", "release_note", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT ("feedback_id", "work_version_id") DO UPDATE
         SET "release_note" = EXCLUDED."release_note",
             "updated_at" = EXCLUDED."updated_at"`,
      [fbId, params.versionId, params.releaseNote.slice(0, 300), params.now],
    );
  }
  return uniqueIds;
}

async function replaceFeedbackIdsForVersionInTx(
  client: PoolClient,
  params: {
    workId: string;
    versionId: string;
    feedbackIds: readonly string[];
    releaseNote: string;
    now: Date;
  },
): Promise<string[]> {
  const uniqueIds = Array.from(new Set(params.feedbackIds));

  // 先校验本次明确提交的新集合全部合法且归属当前作品，防止部分写入
  if (uniqueIds.length > 0) {
    const fbRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "work_feedbacks"
       WHERE "work_id" = $1 AND "id" = ANY($2::bigint[])`,
      [params.workId, uniqueIds],
    );
    if (fbRes.rows.length !== uniqueIds.length) {
      throw new AppError("VALIDATION_ERROR", {
        message: "包含不属于当前作品的建议反馈 ID",
      });
    }
  }

  // 删除不再集合中的旧行（传入空数组 [] 时明确清空全部关联）
  if (uniqueIds.length === 0) {
    await client.query(
      `DELETE FROM "feedback_releases" WHERE "work_version_id" = $1`,
      [params.versionId],
    );
    return [];
  }

  await client.query(
    `DELETE FROM "feedback_releases"
     WHERE "work_version_id" = $1
       AND NOT ("feedback_id" = ANY($2::bigint[]))`,
    [params.versionId, uniqueIds],
  );

  for (const fbId of uniqueIds) {
    await client.query(
      `INSERT INTO "feedback_releases"
         ("feedback_id", "work_version_id", "release_note", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT ("feedback_id", "work_version_id") DO UPDATE
         SET "release_note" = EXCLUDED."release_note",
             "updated_at" = EXCLUDED."updated_at"`,
      [fbId, params.versionId, params.releaseNote.slice(0, 300), params.now],
    );
  }
  return uniqueIds;
}

/**
 * 作者提交版本进入审核（POST /api/work-versions/[id]/submit）。
 * - 仅作者本人可提交；rightsConfirmed 必须为 true
 * - feedbackIds 为 undefined 时保持原关联不变；传数组（含 []）时在同一事务内精确替换集合
 * - 绝不替换 works.current_version_id
 */
export async function submitWorkVersion(params: {
  versionId: string;
  actor: AuthActor;
  rightsConfirmed: boolean;
  expectedVersion?: number;
  feedbackIds?: string[];
  appUrl?: string;
  now?: Date;
}): Promise<{
  id: string;
  workId: string;
  reviewState: "submitted";
  version: number;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (!params.rightsConfirmed) {
    throw new AppError("VALIDATION_ERROR", {
      message: "提交审核前必须确认有权展示全部素材并已说明数据去向",
    });
  }

  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works || !features.workSubmissions) {
      throw new AppError("FORBIDDEN", { message: "当前站点未开启作品投稿审核提交" });
    }

    const vRes = await client.query<{
      id: string;
      work_id: string;
      label: string;
      change_note: string;
      delivery: WorkDelivery;
      module_key: ControlledModuleKey | null;
      external_url: string | null;
      external_requires_login: boolean;
      manifest: Record<string, unknown>;
      media_asset_ids: string[];
      cover_asset_id: string | null;
      privacy_note: string;
      runtime_note: string;
      review_state: WorkReviewState;
      created_by: string;
      version: string;
      author_id: string;
      topic_status: string;
      topic_locked: boolean;
      work_display_status: WorkDisplayStatus;
    }>(
      `SELECT v."id"::text, v."work_id"::text, v."label", v."change_note", v."delivery",
              v."module_key", v."external_url", v."external_requires_login", v."manifest",
              v."media_asset_ids", v."cover_asset_id"::text, v."privacy_note", v."runtime_note",
              v."review_state", v."created_by"::text, v."version"::text,
              t."author_id"::text, t."status" AS topic_status, t."locked" AS topic_locked,
              w."display_status" AS work_display_status
       FROM "work_versions" v
       INNER JOIN "works" w ON w."id" = v."work_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE v."id" = $1
       FOR UPDATE OF v`,
      [params.versionId],
    );
    const ver = vRes.rows[0];
    if (!ver) {
      throw new AppError("NOT_FOUND", { message: "作品版本不存在" });
    }
    const authz = authorizeSync(params.actor, "topic:edit", { authorId: ver.author_id });
    if (!authz.allowed) {
      if (authz.code === "FORBIDDEN" && ver.author_id !== params.actor.id) {
        throw new AppError("FORBIDDEN", { message: "仅作品作者本人可提交该版本审核" });
      }
      throw new AppError(authz.code ?? "FORBIDDEN", { message: authz.reason });
    }
    if (ver.created_by !== params.actor.id) {
      throw new AppError("FORBIDDEN", { message: "仅作品作者本人可提交该版本审核" });
    }
    if (ver.work_display_status === "disabled" || ver.work_display_status === "hidden") {
      throw new AppError("FORBIDDEN", { message: "作品已被停用或隐藏，不能提交审核" });
    }
    if (
      ver.topic_locked ||
      ver.topic_status === "locked" ||
      ver.topic_status === "removed" ||
      ver.topic_status === "hidden"
    ) {
      throw new AppError("FORBIDDEN", { message: "原主题已锁定或不可用，无法提交作品版本审核" });
    }
    if (ver.review_state !== "draft" && ver.review_state !== "rejected") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅草稿或被驳回的版本可提交审核",
        details: { currentReviewState: ver.review_state },
      });
    }
    if (params.expectedVersion !== undefined && Number(ver.version) !== params.expectedVersion) {
      throw new AppError("VERSION_CONFLICT", {
        message: "版本内容已被更新，请刷新页面后重新提交",
      });
    }

    // 提交前复核模块、外链、无代码演示与图片状态（图片若检测失败/命中病毒则立即阻止提交）
    await validateAndNormalizeVersionPayload(client, {
      ownerId: params.actor.id,
      workId: ver.work_id,
      delivery: ver.delivery,
      moduleKey: ver.module_key,
      externalUrl: ver.external_url,
      externalRequiresLogin: ver.external_requires_login,
      manifest: ver.manifest,
      coverAssetId: ver.cover_asset_id,
      mediaAssetIds: Array.isArray(ver.media_asset_ids) ? ver.media_asset_ids : [],
      privacyNote: ver.privacy_note,
      runtimeNote: ver.runtime_note,
      appUrl: params.appUrl,
      requireTechnicalPass: false,
      now,
    });

    if (params.feedbackIds !== undefined) {
      await replaceFeedbackIdsForVersionInTx(client, {
        workId: ver.work_id,
        versionId: ver.id,
        feedbackIds: params.feedbackIds,
        releaseNote: ver.change_note,
        now,
      });
    }

    const upd = await client.query<{ version: string }>(
      `UPDATE "work_versions"
       SET "review_state" = 'submitted',
           "rights_confirmed" = true,
           "review_reason" = NULL,
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1
       RETURNING "version"::text`,
      [ver.id, now],
    );

    await client.query("COMMIT");
    return {
      id: ver.id,
      workId: ver.work_id,
      reviewState: "submitted",
      version: Number(upd.rows[0]!.version),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 作品版本审核处置（POST /api/work-versions/[id]/review）：approve / reject / pause / revoke。
 * 强约束：
 * - 绝对禁止自审（含 owner/admin/moderator）
 * - 版主仅限在任且有 review 权限的分类辖区
 * - 乐观锁 expectedVersion vs works.revision（409 VERSION_CONFLICT）
 * - approve 强验证所有关联媒体已通过技术检测与重编码（绝不跳过查毒）、模块/域名未停用、外链合规
 * - revoke/pause 绝不自动回退到任何历史版本，而是置 current_version_id=NULL & display_status='paused'
 */
export async function reviewWorkVersion(params: {
  versionId: string;
  actor: AuthActor;
  action: "approve" | "reject" | "pause" | "revoke";
  reason: string;
  expectedVersion?: number;
  requestId: string;
  appUrl?: string;
  now?: Date;
  pool?: Pick<Pool, "connect">;
}): Promise<{
  workId: string;
  versionId: string;
  reviewState: WorkReviewState;
  workDisplayStatus: WorkDisplayStatus;
  currentVersionId: string | null;
  workRevision: number;
}> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  const client = await (params.pool ?? getAppPool()).connect();

  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works) {
      throw new AppError("FORBIDDEN", { message: "作品功能当前未开启" });
    }

    // 先锁 works 行，再锁 work_versions 行，保证并发审批顺序一致
    const vRes = await client.query<{
      version_id: string;
      work_id: string;
      topic_id: string;
      category_id: string;
      topic_author_id: string;
      work_current_version_id: string | null;
      work_display_status: WorkDisplayStatus;
      work_revision: string;
      label: string;
      delivery: WorkDelivery;
      module_key: ControlledModuleKey | null;
      external_url: string | null;
      manifest: Record<string, unknown>;
      media_asset_ids: string[];
      cover_asset_id: string | null;
      review_state: WorkReviewState;
      created_by: string;
      rights_confirmed: boolean;
    }>(
      `SELECT
         v."id"::text AS version_id,
         w."id"::text AS work_id,
         w."topic_id"::text AS topic_id,
         t."category_id"::text AS category_id,
         t."author_id"::text AS topic_author_id,
         w."current_version_id"::text AS work_current_version_id,
         w."display_status" AS work_display_status,
         w."revision"::text AS work_revision,
         v."label",
         v."delivery",
         v."module_key",
         v."external_url",
         v."manifest",
         v."media_asset_ids",
         v."cover_asset_id"::text,
         v."review_state",
         v."created_by"::text,
         v."rights_confirmed"
       FROM "work_versions" v
       INNER JOIN "works" w ON w."id" = v."work_id"
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE v."id" = $1
       FOR UPDATE OF w, v`,
      [params.versionId],
    );

    const row = vRes.rows[0];
    if (!row) {
      throw new AppError("NOT_FOUND", { message: "作品版本不存在" });
    }

    const hasModScope =
      params.actor.role === "moderator" && Boolean(params.actor.mfaEnabled)
        ? await hasModeratorCategoryReviewScope(client, params.actor.id, row.category_id, now)
        : false;

    const perm = evaluateWorkReviewPermission({
      actor: params.actor,
      topicAuthorId: row.topic_author_id,
      versionCreatedBy: row.created_by,
      hasCategoryReviewScope: hasModScope,
    });
    if (!perm.allowed) {
      throw new AppError(perm.code === "OK" ? "FORBIDDEN" : perm.code, {
        message: perm.message,
      });
    }

    // 乐观锁：并发审批检测
    const currentRevision = Number(row.work_revision);
    if (params.expectedVersion !== undefined && params.expectedVersion !== currentRevision) {
      throw new AppError("VERSION_CONFLICT", {
        message: "作品状态已被他人并发修改，请刷新审核队列后重试",
        details: { expectedVersion: params.expectedVersion, actualRevision: currentRevision },
      });
    }

    let nextReviewState: WorkReviewState = row.review_state;
    let nextWorkStatus: WorkDisplayStatus = row.work_display_status;
    let nextCurrentVersionId: string | null = row.work_current_version_id;
    let nextRevision = currentRevision;

    if (params.action === "approve") {
      if (row.review_state !== "submitted") {
        throw new AppError("VERSION_CONFLICT", {
          message:
            row.review_state === "revoked"
              ? "已撤销版本不可直接重新激活，须由作者修正并重新提交检测与复审"
              : "仅待审核（submitted）状态的版本可执行通过发布",
          details: { currentReviewState: row.review_state },
        });
      }
      if (!row.rights_confirmed) {
        throw new AppError("VALIDATION_ERROR", {
          message: "作者尚未确认素材展示权限与隐私说明，不能通过审核",
        });
      }
      if (row.work_display_status === "disabled") {
        throw new AppError("FORBIDDEN", {
          message: "作品主记录当前处于应急停用状态，不能直接发布版本",
        });
      }

      // 1) 强校验所有关联媒体必须已通过双遍查毒与重编码（审核员绝不可跳过技术检测）
      const mediaCheck = await validateVersionMediaAssetsInTx(client, {
        ownerId: row.topic_author_id,
        workId: row.work_id,
        coverAssetId: row.cover_asset_id,
        mediaAssetIds: Array.isArray(row.media_asset_ids) ? row.media_asset_ids : [],
        requireTechnicalPass: true,
      });
      for (const asset of mediaCheck.rows) {
        assertWorkMediaPassedTechnicalScan(asset);
      }

      // 2) 校验交付模式对应依赖
      if (row.delivery === "local_module" || row.delivery === "rule_demo") {
        const mod = getControlledModule(row.module_key);
        if (!mod) {
          throw new AppError("VALIDATION_ERROR", { message: "受控模块标识不在白名单中" });
        }
        const ctrl = await isModuleControlDisabled(client, "module", mod.key);
        if (ctrl.disabled) {
          throw new AppError("FORBIDDEN", {
            message: `受控模块 ${mod.displayName} 已被停用，暂不可通过发布`,
          });
        }
        validateControlledModuleManifest(mod.key, row.manifest);
      } else if (row.delivery === "interactive_demo") {
        validateInteractiveDemoGraph(row.manifest);
      } else if (row.delivery === "external_web") {
        if (!row.external_url) {
          throw new AppError("VALIDATION_ERROR", { message: "外部网站版本缺少链接" });
        }
        const ext = await evaluateExternalWorkUrl(client, {
          rawUrl: row.external_url,
          appUrl: params.appUrl,
          enforceExpiry: false,
          now,
        });
        if (!ext.allowed) {
          throw new AppError("OUTBOUND_BLOCKED", {
            message: ext.reason,
            details: { reasonCode: ext.reasonCode },
          });
        }
      }

      // 3) 同步将本版本已过技术检测的 pending_review 图片标记为 ready / approved
      const pendingMediaIds = mediaCheck.rows
        .filter((m) => m.status === "pending_review")
        .map((m) => m.id);
      if (pendingMediaIds.length > 0) {
        await client.query(
          `UPDATE "work_media_assets"
           SET "status" = 'ready',
               "review_state" = 'approved',
               "reviewer_id" = $2,
               "reviewed_at" = $3,
               "failure_category" = NULL,
               "updated_at" = $3
           WHERE "id" = ANY($1::bigint[])
             AND "status" = 'pending_review'
             AND "blocked_digest" = false
             AND "scanned_at" IS NOT NULL
             AND "derived_key" IS NOT NULL
             AND "derived_digest" IS NOT NULL
             AND "scan_result" = 'clean'`,
          [pendingMediaIds, params.actor.id, now],
        );
      }

      // 4) 原子发布版本并更新当前版本指针与乐观锁版本号
      nextReviewState = "approved";
      nextWorkStatus = "published";
      nextCurrentVersionId = row.version_id;
      const extVerifiedAt = row.delivery === "external_web" ? now : null;
      const extExpiresAt = row.delivery === "external_web" ? computeExternalExpiryDate(now) : null;

      await client.query(
        `UPDATE "work_versions"
         SET "review_state" = 'approved',
             "review_reason" = $2,
             "reviewer_id" = $3,
             "reviewed_at" = $4,
             "published_at" = COALESCE("published_at", $4),
             "external_verified_at" = COALESCE($5, "external_verified_at"),
             "external_expires_at" = COALESCE($6, "external_expires_at"),
             "version" = "version" + 1,
             "updated_at" = $4
         WHERE "id" = $1`,
        [row.version_id, reason || "审核通过", params.actor.id, now, extVerifiedAt, extExpiresAt],
      );

      const wUpd = await client.query<{ revision: string }>(
        `UPDATE "works"
         SET "current_version_id" = $2,
             "display_status" = 'published',
             "revision" = "revision" + 1,
             "version" = "version" + 1,
             "updated_at" = $3
         WHERE "id" = $1
         RETURNING "revision"::text`,
        [row.work_id, row.version_id, now],
      );
      nextRevision = Number(wUpd.rows[0]!.revision);

      // 查询本版本已关联的建议反馈 ID，用于 worker 发送合并通知（绝不含原始体验文本）
      const fbRes = await client.query<{ feedback_id: string }>(
        `SELECT "feedback_id"::text FROM "feedback_releases" WHERE "work_version_id" = $1`,
        [row.version_id],
      );
      const feedbackIds = fbRes.rows.map((r) => r.feedback_id);

      await client.query(
        `INSERT INTO "outbox"
           ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
         VALUES ($1, 'work.version_published', $2, $3, $4::jsonb, 'pending', 0, $5)
         ON CONFLICT ("event_key") DO NOTHING`,
        [
          `work.version_published:${row.work_id}:${row.version_id}:r${nextRevision}`,
          row.work_id,
          nextRevision,
          JSON.stringify({
            workId: row.work_id,
            versionId: row.version_id,
            topicId: row.topic_id,
            versionLabel: row.label,
            feedbackIds,
          }),
          now,
        ],
      );
    } else if (params.action === "reject") {
      if (row.review_state !== "submitted") {
        throw new AppError("VERSION_CONFLICT", { message: "仅待审核版本可执行驳回" });
      }
      nextReviewState = "rejected";
      await client.query(
        `UPDATE "work_versions"
         SET "review_state" = 'rejected',
             "review_reason" = $2,
             "reviewer_id" = $3,
             "reviewed_at" = $4,
             "version" = "version" + 1,
             "updated_at" = $4
         WHERE "id" = $1`,
        [row.version_id, reason || "内容或素材未通过审核，请修改后重提", params.actor.id, now],
      );
      const wUpd = await client.query<{ revision: string }>(
        `UPDATE "works"
         SET "revision" = "revision" + 1, "version" = "version" + 1, "updated_at" = $2
         WHERE "id" = $1
         RETURNING "revision"::text`,
        [row.work_id, now],
      );
      nextRevision = Number(wUpd.rows[0]!.revision);
    } else {
      // pause / revoke：绝不自动回退到任何旧版本，置 current_version_id=NULL & display_status='paused'
      nextReviewState = params.action === "revoke" ? "revoked" : "paused";
      const actionReason = reason || (params.action === "revoke" ? "审核撤销版本" : "审核暂停版本");

      await client.query(
        `UPDATE "work_versions"
         SET "review_state" = $2,
             "review_reason" = $3,
             "reviewer_id" = $4,
             "reviewed_at" = $5,
             "revoked_at" = CASE WHEN $2 = 'revoked' THEN $5 ELSE "revoked_at" END,
             "revoked_reason" = CASE WHEN $2 = 'revoked' THEN $3 ELSE "revoked_reason" END,
             "version" = "version" + 1,
             "updated_at" = $5
         WHERE "id" = $1`,
        [row.version_id, nextReviewState, actionReason, params.actor.id, now],
      );

      if (row.work_current_version_id === row.version_id) {
        nextCurrentVersionId = null;
        nextWorkStatus = "paused";
        const wUpd = await client.query<{ revision: string }>(
          `UPDATE "works"
           SET "current_version_id" = NULL,
               "display_status" = 'paused',
               "featured" = false,
               "revision" = "revision" + 1,
               "version" = "version" + 1,
               "updated_at" = $2
           WHERE "id" = $1
           RETURNING "revision"::text`,
          [row.work_id, now],
        );
        nextRevision = Number(wUpd.rows[0]!.revision);
      } else {
        const wUpd = await client.query<{ revision: string }>(
          `UPDATE "works"
           SET "revision" = "revision" + 1, "version" = "version" + 1, "updated_at" = $2
           WHERE "id" = $1
           RETURNING "revision"::text`,
          [row.work_id, now],
        );
        nextRevision = Number(wUpd.rows[0]!.revision);
      }
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: `work_version.${params.action}`,
      target: `work_version:${row.version_id}`,
      reason: reason || params.action,
      maskedDiff: {
        workId: row.work_id,
        versionId: row.version_id,
        beforeReviewState: row.review_state,
        afterReviewState: nextReviewState,
        beforeWorkStatus: row.work_display_status,
        afterWorkStatus: nextWorkStatus,
        currentVersionId: nextCurrentVersionId,
        workRevision: nextRevision,
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    return {
      workId: row.work_id,
      versionId: row.version_id,
      reviewState: nextReviewState,
      workDisplayStatus: nextWorkStatus,
      currentVersionId: nextCurrentVersionId,
      workRevision: nextRevision,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 轻量运行态状态探针（GET /api/work-versions/[id]/runtime-status）：
 * 运行中受控模块定期检查，一旦全局开关关闭、模块被停用、作品被暂停/撤销或外链过期即立即停止运行。
 */
export async function getWorkVersionRuntimeStatus(params: {
  versionId: string;
  appUrl?: string;
  now?: Date;
}): Promise<{
  versionId: string;
  workId: string;
  allowed: boolean;
  reasonCode: string;
  reason: string;
  workRevision: number;
  checkedAt: string;
}> {
  const now = params.now ?? new Date();
  const pool = getAppPool();
  const features = await getWorksFeatures({ bypassCache: true });

  const res = await pool.query<{
    version_id: string;
    work_id: string;
    delivery: WorkDelivery;
    module_key: ControlledModuleKey | null;
    external_url: string | null;
    external_verified_at: Date | null;
    external_expires_at: Date | null;
    external_reputation_status: "unverified_local_only" | "clean" | "flagged" | "expired" | "error";
    review_state: WorkReviewState;
    work_display_status: WorkDisplayStatus;
    work_revision: string;
    topic_status: string;
  }>(
    `SELECT
       v."id"::text AS version_id,
       w."id"::text AS work_id,
       v."delivery",
       v."module_key",
       v."external_url",
       v."external_verified_at",
       v."external_expires_at",
       v."external_reputation_status",
       v."review_state",
       w."display_status" AS work_display_status,
       w."revision"::text AS work_revision,
       t."status" AS topic_status
     FROM "work_versions" v
     INNER JOIN "works" w ON w."id" = v."work_id"
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     WHERE v."id" = $1`,
    [params.versionId],
  );

  const row = res.rows[0];
  if (!row) {
    return {
      versionId: params.versionId,
      workId: "0",
      allowed: false,
      reasonCode: "not_found",
      reason: "作品版本不存在",
      workRevision: 0,
      checkedAt: now.toISOString(),
    };
  }

  const workRevision = Number(row.work_revision);

  if (!features.works) {
    return {
      versionId: row.version_id,
      workId: row.work_id,
      allowed: false,
      reasonCode: "works_disabled",
      reason: "作品功能已关闭",
      workRevision,
      checkedAt: now.toISOString(),
    };
  }

  if (row.topic_status !== "published" && row.topic_status !== "locked") {
    return {
      versionId: row.version_id,
      workId: row.work_id,
      allowed: false,
      reasonCode: "topic_unavailable",
      reason: "所属主题当前不可见",
      workRevision,
      checkedAt: now.toISOString(),
    };
  }

  if (row.work_display_status !== "published" || row.review_state !== "approved") {
    return {
      versionId: row.version_id,
      workId: row.work_id,
      allowed: false,
      reasonCode: "version_inactive",
      reason: "该作品版本已暂停、撤销或未发布",
      workRevision,
      checkedAt: now.toISOString(),
    };
  }

  if (row.delivery === "external_web") {
    if (!row.external_url) {
      return {
        versionId: row.version_id,
        workId: row.work_id,
        allowed: false,
        reasonCode: "invalid_external",
        reason: "外部入口缺失",
        workRevision,
        checkedAt: now.toISOString(),
      };
    }
    const ext = await evaluateExternalWorkUrl(pool, {
      rawUrl: row.external_url,
      appUrl: params.appUrl,
      verifiedAt: row.external_verified_at,
      expiresAt: row.external_expires_at,
      reputationStatus: row.external_reputation_status,
      enforceExpiry: true,
      now,
    });
    return {
      versionId: row.version_id,
      workId: row.work_id,
      allowed: ext.allowed,
      reasonCode: ext.reasonCode,
      reason: ext.reason,
      workRevision,
      checkedAt: now.toISOString(),
    };
  }

  if (!features.workRuntime) {
    return {
      versionId: row.version_id,
      workId: row.work_id,
      allowed: false,
      reasonCode: "runtime_disabled",
      reason: "站内互动运行开关已关闭，讨论区仍可阅读",
      workRevision,
      checkedAt: now.toISOString(),
    };
  }

  if (row.module_key) {
    const ctrl = await isModuleControlDisabled(pool, "module", row.module_key);
    if (ctrl.disabled) {
      return {
        versionId: row.version_id,
        workId: row.work_id,
        allowed: false,
        reasonCode: "module_disabled",
        reason: ctrl.reason ?? "受控模块已应急停用",
        workRevision,
        checkedAt: now.toISOString(),
      };
    }
  }

  return {
    versionId: row.version_id,
    workId: row.work_id,
    allowed: true,
    reasonCode: "ok",
    reason: "运行状态正常",
    workRevision,
    checkedAt: now.toISOString(),
  };
}
