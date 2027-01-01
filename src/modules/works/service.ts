import crypto from "node:crypto";
import type { PoolClient } from "pg";
import type { AllSettings } from "@/contracts/settings";
import type {
  ControlledModuleKey,
  WorkDelivery,
  WorkDisplayStatus,
  WorkKind,
  WorkReviewState,
} from "@/contracts/works";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { getActiveModeratorCategoryIds, writeAdminAudit } from "@/modules/admin/guard";
import {
  clearRuntimeSettingsCache,
  getEffectiveRuntimeSection,
  readPublishedFeaturesInTx,
} from "@/modules/community/runtime-settings";
import type { AuthActor } from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { ensureWorkVersionOutboundRef } from "@/modules/outbound/service";
import {
  EXTERNAL_SITE_WARNING_LABEL,
  UNVERIFIED_REPUTATION_LABEL,
  evaluateExternalWorkUrl,
  type WorkExternalGuardEvaluation,
} from "./external-guard";
import {
  LocalWorkMediaStorage,
  MAX_WORK_MEDIA_BYTES,
  generateWorkMediaKey,
  mapFailureCategoryToUi,
  precheckWorkMediaBuffer,
  type WorkMediaFailureCategoryDb,
  type WorkMediaStorage,
} from "./media-security";
import { CONTROLLED_MODULES, getControlledModule } from "./modules-registry";

export type WorksFeaturesSnapshot = Pick<
  AllSettings["features"],
  | "works"
  | "workSubmissions"
  | "workRuntime"
  | "workFeatured"
  | "workSampleGallery"
  | "workImageUpload"
>;

export interface WorkSecurityBadges {
  accessBadge: string;
  mediaScanBadge: string | null;
  externalBadge: string | null;
  reputationBadge: string | null;
}

export interface WorkAllowedActions {
  canView: boolean;
  canRun: boolean;
  canOpenExternal: boolean;
  canEditDraft: boolean;
  canCreateVersion: boolean;
  canSubmitVersion: boolean;
  canReview: boolean;
  canDecideFeedback: boolean;
  canManageFeature: boolean;
  canDisable: boolean;
}

export interface WorkReviewPermissionDecision {
  allowed: boolean;
  code: "OK" | "UNAUTHORIZED" | "FORBIDDEN" | "MFA_REQUIRED" | "RECUSAL_REQUIRED" | "SCOPE_DENIED";
  message: string;
}

/**
 * 纯策略校验：严格禁止自审（含 owner/admin/moderator），并强制按角色与版主辖区核验。
 */
export function evaluateWorkReviewPermission(params: {
  actor: AuthActor;
  topicAuthorId: string;
  versionCreatedBy: string;
  hasCategoryReviewScope: boolean;
}): WorkReviewPermissionDecision {
  const { actor, topicAuthorId, versionCreatedBy, hasCategoryReviewScope } = params;
  if (!actor.id || actor.role === "guest") {
    return { allowed: false, code: "UNAUTHORIZED", message: "请先登录" };
  }
  if (actor.status && actor.status !== "active") {
    return { allowed: false, code: "FORBIDDEN", message: "当前账号状态受限，无法执行审核" };
  }
  // 严格禁止自审：即使身为所有者或管理员，也不能审核本人发起的作品或版本
  if (actor.id === topicAuthorId || actor.id === versionCreatedBy) {
    return {
      allowed: false,
      code: "RECUSAL_REQUIRED",
      message: "作者本人不得自审自己的作品或版本，须由其他有权限的审核员复核",
    };
  }
  const isGlobalAdmin = actor.role === "admin" || actor.role === "owner";
  if (isGlobalAdmin) {
    if (!actor.mfaEnabled) {
      return {
        allowed: false,
        code: "MFA_REQUIRED",
        message: "管理角色执行作品审核前必须启用二步验证",
      };
    }
    return { allowed: true, code: "OK", message: "管理员全局审核权限通过" };
  }
  if (actor.role === "moderator") {
    if (!actor.mfaEnabled) {
      return {
        allowed: false,
        code: "MFA_REQUIRED",
        message: "版主执行作品审核前必须启用二步验证",
      };
    }
    if (!hasCategoryReviewScope) {
      return {
        allowed: false,
        code: "SCOPE_DENIED",
        message: "无该主题所属分类的有效版主审核权限",
      };
    }
    return { allowed: true, code: "OK", message: "版主辖区审核权限通过" };
  }
  return { allowed: false, code: "FORBIDDEN", message: "仅具备对应权限的版主或管理员可审核作品" };
}

/**
 * 纯策略计算：把功能开关、模块应急控制、外链守卫与用户角色取交集，得出服务端权威 allowedActions。
 */
export function computeWorkAllowedActions(params: {
  features: WorksFeaturesSnapshot;
  actor: AuthActor;
  topicAuthorId: string;
  workDisplayStatus: WorkDisplayStatus;
  activeVersion: {
    delivery: WorkDelivery;
    moduleKey: ControlledModuleKey | null;
    reviewState: WorkReviewState;
    createdBy: string;
  } | null;
  moduleDisabled: boolean;
  externalGuard: WorkExternalGuardEvaluation | null;
  hasCategoryReviewScope: boolean;
}): WorkAllowedActions {
  const {
    features,
    actor,
    topicAuthorId,
    workDisplayStatus,
    activeVersion,
    moduleDisabled,
    externalGuard,
    hasCategoryReviewScope,
  } = params;

  const isGlobalAdmin = (actor.role === "admin" || actor.role === "owner") && Boolean(actor.mfaEnabled);
  const isAuthor = Boolean(actor.id && actor.id === topicAuthorId);
  const reviewPerm = activeVersion
    ? evaluateWorkReviewPermission({
        actor,
        topicAuthorId,
        versionCreatedBy: activeVersion.createdBy,
        hasCategoryReviewScope,
      })
    : evaluateWorkReviewPermission({
        actor,
        topicAuthorId,
        versionCreatedBy: topicAuthorId,
        hasCategoryReviewScope,
      });

  const isPublished = workDisplayStatus === "published";
  const canView =
    features.works &&
    (isPublished || workDisplayStatus === "paused" || isAuthor || isGlobalAdmin || hasCategoryReviewScope);

  const isRunnableDelivery =
    activeVersion !== null &&
    (activeVersion.delivery === "local_module" ||
      activeVersion.delivery === "interactive_demo" ||
      activeVersion.delivery === "rule_demo" ||
      activeVersion.delivery === "prerecorded");

  const canRun =
    canView &&
    features.workRuntime &&
    isPublished &&
    activeVersion !== null &&
    activeVersion.reviewState === "approved" &&
    isRunnableDelivery &&
    !moduleDisabled;

  const canOpenExternal =
    canView &&
    isPublished &&
    activeVersion !== null &&
    activeVersion.reviewState === "approved" &&
    activeVersion.delivery === "external_web" &&
    Boolean(externalGuard?.allowed);

  const canEditDraft = features.works && features.workSubmissions && isAuthor && workDisplayStatus !== "disabled";
  const canCreateVersion = canEditDraft;
  const canSubmitVersion = canEditDraft;

  return {
    canView,
    canRun,
    canOpenExternal,
    canEditDraft,
    canCreateVersion,
    canSubmitVersion,
    canReview: features.works && reviewPerm.allowed,
    canDecideFeedback: features.works && isAuthor && workDisplayStatus !== "disabled" && workDisplayStatus !== "hidden",
    canManageFeature: features.works && features.workFeatured && isGlobalAdmin,
    canDisable: features.works && (isGlobalAdmin || hasCategoryReviewScope),
  };
}

/**
 * 生成严格符合安全边界的访客界面徽章文案（绝不输出「绝对安全」「无毒认证」等夸大承诺）。
 */
export function buildWorkSecurityBadges(params: {
  delivery: WorkDelivery;
  hasApprovedReadyImages: boolean;
  externalGuard: WorkExternalGuardEvaluation | null;
}): WorkSecurityBadges {
  let accessBadge: string;
  switch (params.delivery) {
    case "local_module":
      accessBadge = "本地互动演示";
      break;
    case "interactive_demo":
      accessBadge = "本地互动演示";
      break;
    case "rule_demo":
      accessBadge = "本地互动演示（规则演示）";
      break;
    case "prerecorded":
      accessBadge = "本地互动演示（预录回放）";
      break;
    case "external_web":
      accessBadge = EXTERNAL_SITE_WARNING_LABEL;
      break;
    case "intro_only":
      accessBadge = "图文介绍";
      break;
  }

  return {
    accessBadge,
    mediaScanBadge: params.hasApprovedReadyImages ? "图片检测未发现已知威胁" : null,
    externalBadge: params.delivery === "external_web" ? EXTERNAL_SITE_WARNING_LABEL : null,
    reputationBadge:
      params.delivery === "external_web"
        ? (params.externalGuard?.reputationLabel ?? UNVERIFIED_REPUTATION_LABEL)
        : null,
  };
}

export async function getWorksFeatures(
  options: { bypassCache?: boolean; client?: DbQueryable } = {},
): Promise<WorksFeaturesSnapshot> {
  if (options.client) {
    const f = await readPublishedFeaturesInTx(options.client);
    return {
      works: f.works,
      workSubmissions: f.workSubmissions,
      workRuntime: f.workRuntime,
      workFeatured: f.workFeatured,
      workSampleGallery: f.workSampleGallery,
      workImageUpload: f.workImageUpload,
    };
  }
  const f = await getEffectiveRuntimeSection("features", { bypassCache: options.bypassCache });
  return {
    works: f.works,
    workSubmissions: f.workSubmissions,
    workRuntime: f.workRuntime,
    workFeatured: f.workFeatured,
    workSampleGallery: f.workSampleGallery,
    workImageUpload: f.workImageUpload,
  };
}

export async function hasModeratorCategoryReviewScope(
  db: DbQueryable,
  userId: string | null,
  categoryId: string,
  now: Date = new Date(),
): Promise<boolean> {
  if (!userId) return false;
  const res = await db.query<{ permissions: unknown }>(
    `SELECT "permissions"
     FROM "moderator_scopes"
     WHERE "user_id" = $1
       AND "category_id" = $2
       AND "state" = 'active'
       AND "starts_at" <= $3
       AND "ends_at" > $3
     LIMIT 1`,
    [userId, categoryId, now],
  );
  const perms = res.rows[0]?.permissions;
  return Array.isArray(perms) && perms.includes("review");
}

export async function isModuleControlDisabled(
  db: DbQueryable,
  scope: "module" | "domain" | "digest",
  targetKey: string,
): Promise<{ disabled: boolean; reason: string | null }> {
  const res = await db.query<{ enabled: boolean; reason: string }>(
    `SELECT "enabled", "reason"
     FROM "work_module_controls"
     WHERE "scope" = $1 AND "target_key" = $2
     LIMIT 1`,
    [scope, targetKey],
  );
  const row = res.rows[0];
  if (!row || row.enabled) {
    return { disabled: false, reason: null };
  }
  return { disabled: true, reason: row.reason || "该目标已被管理员应急停用" };
}

export async function getDisabledModuleKeys(db: DbQueryable): Promise<Set<string>> {
  const res = await db.query<{ target_key: string }>(
    `SELECT "target_key"
     FROM "work_module_controls"
     WHERE "scope" = 'module' AND "enabled" = false`,
  );
  return new Set(res.rows.map((r) => r.target_key));
}

export interface PublicWorkListItem {
  id: string;
  topicId: string;
  topicTitle: string;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  author: {
    id: string;
    username: string;
    displayName: string;
  };
  kind: WorkKind;
  displayStatus: WorkDisplayStatus;
  featured: boolean;
  featuredNote: string | null;
  revision: number;
  replyCount: number;
  currentVersion: {
    id: string;
    label: string;
    tagline: string;
    changeNote: string;
    ask: string;
    delivery: WorkDelivery;
    moduleKey: ControlledModuleKey | null;
    reviewState: WorkReviewState;
    coverUrl: string | null;
    coverAlt: string;
    publishedAt: string | null;
    runnable: boolean;
  };
  badges: WorkSecurityBadges;
  updatedAt: string;
}

/**
 * 公开作品列表：严格按开关与已发布可见权限过滤后分页，精选最多返回 1 条（未开启精选或无记录时返回 null，零留白）。
 */
export async function listPublicWorks(params: {
  kind?: WorkKind;
  delivery?: WorkDelivery;
  runnable?: boolean;
  page?: number;
  pageSize?: number;
  now?: Date;
}): Promise<{
  enabled: boolean;
  runtimeEnabled: boolean;
  featuredEnabled: boolean;
  sampleGalleryEnabled: boolean;
  featured: PublicWorkListItem | null;
  items: PublicWorkListItem[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}> {
  const now = params.now ?? new Date();
  const page = Math.max(1, Math.min(10_000, Math.trunc(params.page ?? 1)));
  const pageSize = Math.max(1, Math.min(50, Math.trunc(params.pageSize ?? 20)));
  const offset = (page - 1) * pageSize;

  const features = await getWorksFeatures();
  if (!features.works) {
    return {
      enabled: false,
      runtimeEnabled: false,
      featuredEnabled: false,
      sampleGalleryEnabled: false,
      featured: null,
      items: [],
      page,
      pageSize,
      total: 0,
      hasMore: false,
    };
  }

  const pool = getAppPool();
  const disabledModules = await getDisabledModuleKeys(pool);

  const conditions: string[] = [
    `w."display_status" = 'published'`,
    `w."current_version_id" IS NOT NULL`,
    `v."review_state" = 'approved'`,
    `t."status" IN ('published', 'locked')`,
    `c."status" = 'active'`,
  ];
  const values: unknown[] = [];

  if (params.kind) {
    values.push(params.kind);
    conditions.push(`w."kind" = $${values.length}`);
  }
  if (params.delivery) {
    values.push(params.delivery);
    conditions.push(`v."delivery" = $${values.length}`);
  }
  if (params.runnable) {
    if (!features.workRuntime) {
      return {
        enabled: true,
        runtimeEnabled: false,
        featuredEnabled: features.workFeatured,
        sampleGalleryEnabled: features.workSampleGallery,
        featured: null,
        items: [],
        page,
        pageSize,
        total: 0,
        hasMore: false,
      };
    }
    conditions.push(`v."delivery" IN ('local_module', 'interactive_demo', 'rule_demo', 'prerecorded')`);
    if (disabledModules.size > 0) {
      values.push(Array.from(disabledModules));
      conditions.push(`(v."module_key" IS NULL OR NOT (v."module_key" = ANY($${values.length}::text[])))`);
    }
  }

  const whereSql = conditions.join(" AND ");

  const selectColumns = `
    SELECT
      w."id"::text AS work_id,
      w."topic_id"::text AS topic_id,
      w."kind",
      w."display_status",
      w."featured",
      w."featured_until",
      w."featured_note",
      w."revision"::text AS revision,
      w."updated_at",
      t."title" AS topic_title,
      t."category_id"::text AS category_id,
      t."reply_count"::text AS reply_count,
      c."slug" AS category_slug,
      c."name" AS category_name,
      u."id"::text AS author_id,
      u."username" AS author_username,
      u."display_name" AS author_display_name,
      v."id"::text AS version_id,
      v."label",
      v."tagline",
      v."change_note",
      v."ask",
      v."delivery",
      v."module_key",
      v."review_state",
      v."cover_asset_id"::text AS cover_asset_id,
      v."cover_alt",
      v."published_at",
      v."external_url",
      v."external_verified_at",
      v."external_expires_at",
      v."external_reputation_status",
      m."status" AS cover_status,
      m."review_state" AS cover_review_state,
      m."blocked_digest" AS cover_blocked_digest
    FROM "works" w
    INNER JOIN "work_versions" v ON v."id" = w."current_version_id" AND v."work_id" = w."id"
    INNER JOIN "topics" t ON t."id" = w."topic_id"
    INNER JOIN "categories" c ON c."id" = t."category_id"
    INNER JOIN "users" u ON u."id" = t."author_id"
    LEFT JOIN "work_media_assets" m ON m."id" = v."cover_asset_id"
  `;

  type RowType = {
    work_id: string;
    topic_id: string;
    kind: WorkKind;
    display_status: WorkDisplayStatus;
    featured: boolean;
    featured_until: Date | null;
    featured_note: string | null;
    revision: string;
    updated_at: Date;
    topic_title: string;
    category_id: string;
    reply_count: string;
    category_slug: string;
    category_name: string;
    author_id: string;
    author_username: string;
    author_display_name: string;
    version_id: string;
    label: string;
    tagline: string;
    change_note: string;
    ask: string;
    delivery: WorkDelivery;
    module_key: ControlledModuleKey | null;
    review_state: WorkReviewState;
    cover_asset_id: string | null;
    cover_alt: string;
    published_at: Date | null;
    external_url: string | null;
    external_verified_at: Date | null;
    external_expires_at: Date | null;
    external_reputation_status: string;
    cover_status: string | null;
    cover_review_state: string | null;
    cover_blocked_digest: boolean | null;
  };

  const mapRow = (row: RowType): PublicWorkListItem => {
    const coverReady =
      Boolean(row.cover_asset_id) &&
      row.cover_status === "ready" &&
      row.cover_review_state === "approved" &&
      !row.cover_blocked_digest;
    const isModDisabled = row.module_key ? disabledModules.has(row.module_key) : false;
    const runnable =
      features.workRuntime &&
      !isModDisabled &&
      (row.delivery === "local_module" ||
        row.delivery === "interactive_demo" ||
        row.delivery === "rule_demo" ||
        row.delivery === "prerecorded");

    const badges = buildWorkSecurityBadges({
      delivery: row.delivery,
      hasApprovedReadyImages: coverReady,
      externalGuard: null,
    });

    const isFeaturedActive =
      features.workFeatured &&
      row.featured &&
      (!row.featured_until || row.featured_until.getTime() > now.getTime());

    return {
      id: row.work_id,
      topicId: row.topic_id,
      topicTitle: row.topic_title,
      categoryId: row.category_id,
      categorySlug: row.category_slug,
      categoryName: row.category_name,
      author: {
        id: row.author_id,
        username: row.author_username,
        displayName: row.author_display_name,
      },
      kind: row.kind,
      displayStatus: row.display_status,
      featured: isFeaturedActive,
      featuredNote: isFeaturedActive ? row.featured_note : null,
      revision: Number(row.revision),
      replyCount: Number(row.reply_count),
      currentVersion: {
        id: row.version_id,
        label: row.label,
        tagline: row.tagline,
        changeNote: row.change_note,
        ask: row.ask,
        delivery: row.delivery,
        moduleKey: row.module_key,
        reviewState: row.review_state,
        coverUrl: coverReady && row.cover_asset_id ? `/api/work-media/${row.cover_asset_id}` : null,
        coverAlt: row.cover_alt,
        publishedAt: row.published_at ? row.published_at.toISOString() : null,
        runnable,
      },
      badges,
      updatedAt: row.updated_at.toISOString(),
    };
  };

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM "works" w
     INNER JOIN "work_versions" v ON v."id" = w."current_version_id" AND v."work_id" = w."id"
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.total ?? "0");

  const listValues = [...values, pageSize, offset];
  const rowsRes = await pool.query<RowType>(
    `${selectColumns}
     WHERE ${whereSql}
     ORDER BY v."published_at" DESC NULLS LAST, w."id" DESC
     LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  // 精选卡片：最多 1 条有效精选；关闭 workFeatured 或无记录时返回 null（零留白）
  let featured: PublicWorkListItem | null = null;
  if (features.workFeatured && page === 1 && !params.kind && !params.delivery && !params.runnable) {
    const featRes = await pool.query<RowType>(
      `${selectColumns}
       WHERE w."display_status" = 'published'
         AND w."current_version_id" IS NOT NULL
         AND v."review_state" = 'approved'
         AND t."status" IN ('published', 'locked')
         AND c."status" = 'active'
         AND w."featured" = true
         AND (w."featured_until" IS NULL OR w."featured_until" > $1)
       ORDER BY w."updated_at" DESC, w."id" DESC
       LIMIT 1`,
      [now],
    );
    if (featRes.rows[0]) {
      featured = mapRow(featRes.rows[0]);
    }
  }

  const items = rowsRes.rows.map(mapRow);
  return {
    enabled: true,
    runtimeEnabled: features.workRuntime,
    featuredEnabled: features.workFeatured,
    sampleGalleryEnabled: features.workSampleGallery,
    featured,
    items,
    page,
    pageSize,
    total,
    hasMore: offset + items.length < total,
  };
}

export interface WorkVersionDetailDto {
  id: string;
  workId: string;
  label: string;
  tagline: string;
  changeNote: string;
  ask: string;
  privacyNote: string;
  runtimeNote: string;
  delivery: WorkDelivery;
  moduleKey: ControlledModuleKey | null;
  moduleBuildVersion: string | null;
  manifest: Record<string, unknown>;
  coverAssetId: string | null;
  coverUrl: string | null;
  coverAlt: string;
  mediaAssetIds: string[];
  reviewState: WorkReviewState;
  reviewReason: string | null;
  reviewedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  publishedAt: string | null;
  createdBy: string;
  rightsConfirmed: boolean;
  externalUrl: string | null;
  externalHostAscii: string | null;
  externalRequiresLogin: boolean;
  externalVerifiedAt: string | null;
  externalReputationStatus: string;
  externalGuard: WorkExternalGuardEvaluation | null;
  externalJumpRef: string | null;
  version: number;
  createdAt: string;
}

export interface WorkDetailDto {
  id: string;
  topicId: string;
  topicTitle: string;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  author: {
    id: string;
    username: string;
    displayName: string;
  };
  kind: WorkKind;
  displayStatus: WorkDisplayStatus;
  currentVersionId: string | null;
  featured: boolean;
  featuredUntil: string | null;
  featuredNote: string | null;
  disabledReason: string | null;
  revision: number;
  activeVersion: WorkVersionDetailDto | null;
  versions: WorkVersionDetailDto[];
  allowedActions: WorkAllowedActions;
  badges: WorkSecurityBadges;
  moduleControl: {
    moduleKey: ControlledModuleKey | null;
    disabled: boolean;
    reason: string | null;
  };
  features: WorksFeaturesSnapshot;
  updatedAt: string;
}

/**
 * 读取作品详情（支持按 workId 或 topicId），实时复核外链守卫、模块控制、功能开关与服务端 allowedActions。
 */
export async function getWorkDetail(params: {
  workId?: string;
  topicId?: string;
  requestedVersionId?: string | null;
  actor: AuthActor;
  appUrl?: string;
  now?: Date;
}): Promise<WorkDetailDto> {
  const now = params.now ?? new Date();
  const features = await getWorksFeatures();
  if (!features.works) {
    throw new AppError("NOT_FOUND", { message: "作品功能当前未开启" });
  }
  if (!params.workId && !params.topicId) {
    throw new AppError("BAD_REQUEST", { message: "缺少作品或主题标识" });
  }

  const pool = getAppPool();
  const whereClause = params.workId ? `w."id" = $1` : `w."topic_id" = $1`;
  const lookupVal = params.workId ?? params.topicId!;

  const wRes = await pool.query<{
    id: string;
    topic_id: string;
    kind: WorkKind;
    current_version_id: string | null;
    display_status: WorkDisplayStatus;
    featured: boolean;
    featured_until: Date | null;
    featured_note: string | null;
    disabled_reason: string | null;
    revision: string;
    updated_at: Date;
    topic_title: string;
    topic_status: string;
    topic_author_id: string;
    category_id: string;
    category_slug: string;
    category_name: string;
    author_username: string;
    author_display_name: string;
  }>(
    `SELECT
       w."id"::text,
       w."topic_id"::text,
       w."kind",
       w."current_version_id"::text,
       w."display_status",
       w."featured",
       w."featured_until",
       w."featured_note",
       w."disabled_reason",
       w."revision"::text,
       w."updated_at",
       t."title" AS topic_title,
       t."status" AS topic_status,
       t."author_id"::text AS topic_author_id,
       t."category_id"::text AS category_id,
       c."slug" AS category_slug,
       c."name" AS category_name,
       u."username" AS author_username,
       u."display_name" AS author_display_name
     FROM "works" w
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     WHERE ${whereClause}
     LIMIT 1`,
    [lookupVal],
  );

  const work = wRes.rows[0];
  if (!work) {
    throw new AppError("NOT_FOUND", { message: "作品不存在" });
  }

  const isGlobalAdmin =
    (params.actor.role === "admin" || params.actor.role === "owner") && Boolean(params.actor.mfaEnabled);
  const isAuthor = Boolean(params.actor.id && params.actor.id === work.topic_author_id);
  const hasModScope =
    params.actor.role === "moderator" && Boolean(params.actor.mfaEnabled)
      ? await hasModeratorCategoryReviewScope(pool, params.actor.id, work.category_id, now)
      : false;

  const isPublicTopic = work.topic_status === "published" || work.topic_status === "locked";
  const canSeeUnpublished = isAuthor || isGlobalAdmin || hasModScope;

  if ((!isPublicTopic || work.display_status === "draft" || work.display_status === "hidden") && !canSeeUnpublished) {
    throw new AppError("NOT_FOUND", { message: "作品不存在或尚未公开发布" });
  }

  const vRes = await pool.query<{
    id: string;
    work_id: string;
    label: string;
    tagline: string;
    change_note: string;
    ask: string;
    privacy_note: string;
    runtime_note: string;
    delivery: WorkDelivery;
    module_key: ControlledModuleKey | null;
    external_url: string | null;
    external_host_ascii: string | null;
    external_requires_login: boolean;
    external_verified_at: Date | null;
    external_expires_at: Date | null;
    external_reputation_status: "unverified_local_only" | "clean" | "flagged" | "expired" | "error";
    manifest: Record<string, unknown>;
    media_asset_ids: string[];
    cover_asset_id: string | null;
    cover_alt: string;
    review_state: WorkReviewState;
    review_reason: string | null;
    reviewed_at: Date | null;
    revoked_at: Date | null;
    revoked_reason: string | null;
    published_at: Date | null;
    created_by: string;
    rights_confirmed: boolean;
    version: string;
    created_at: Date;
  }>(
    `SELECT
       "id"::text, "work_id"::text, "label", "tagline", "change_note", "ask",
       "privacy_note", "runtime_note", "delivery", "module_key", "external_url",
       "external_host_ascii", "external_requires_login", "external_verified_at", "external_expires_at",
       "external_reputation_status", "manifest", "media_asset_ids",
       "cover_asset_id"::text, "cover_alt", "review_state", "review_reason",
       "reviewed_at", "revoked_at", "revoked_reason", "published_at",
       "created_by"::text, "rights_confirmed", "version"::text, "created_at"
     FROM "work_versions"
     WHERE "work_id" = $1
     ORDER BY "published_at" DESC NULLS LAST, "id" DESC`,
    [work.id],
  );

  // 普通访客仅能看到已过审发布的历史版本（以及当前版本）
  const visibleVersionsRaw = vRes.rows.filter((v) => {
    if (canSeeUnpublished) return true;
    return v.review_state === "approved" && v.published_at !== null;
  });

  // 批量查询关联图片资产的就绪状态，避免 N+1
  const allAssetIds = new Set<string>();
  for (const v of visibleVersionsRaw) {
    if (v.cover_asset_id) allAssetIds.add(v.cover_asset_id);
    if (Array.isArray(v.media_asset_ids)) {
      for (const id of v.media_asset_ids) {
        if (typeof id === "string") allAssetIds.add(id);
      }
    }
  }
  const mediaStatusMap = new Map<
    string,
    { status: string; reviewState: string; blockedDigest: boolean; derivedKey: string | null }
  >();
  if (allAssetIds.size > 0) {
    const mRes = await pool.query<{
      id: string;
      status: string;
      review_state: string;
      blocked_digest: boolean;
      derived_key: string | null;
    }>(
      `SELECT "id"::text, "status", "review_state", "blocked_digest", "derived_key"
       FROM "work_media_assets"
       WHERE "id" = ANY($1::bigint[])`,
      [Array.from(allAssetIds)],
    );
    for (const m of mRes.rows) {
      mediaStatusMap.set(m.id, {
        status: m.status,
        reviewState: m.review_state,
        blockedDigest: m.blocked_digest,
        derivedKey: m.derived_key,
      });
    }
  }

  const versions: WorkVersionDetailDto[] = [];
  for (const v of visibleVersionsRaw) {
    let externalGuard: WorkExternalGuardEvaluation | null = null;
    if (v.delivery === "external_web" && v.external_url) {
      externalGuard = await evaluateExternalWorkUrl(pool, {
        rawUrl: v.external_url,
        appUrl: params.appUrl,
        verifiedAt: v.external_verified_at,
        expiresAt: v.external_expires_at,
        reputationStatus: v.external_reputation_status,
        enforceExpiry: v.review_state === "approved",
        now,
      });
    }

    let externalJumpRef: string | null = null;
    if (
      v.delivery === "external_web" &&
      v.external_url &&
      externalGuard?.allowed &&
      work.display_status === "published" &&
      v.review_state === "approved" &&
      !v.revoked_at
    ) {
      try {
        const rawAppUrl = params.appUrl ?? process.env.APP_URL ?? "http://127.0.0.1:3000";
        let resolvedOrigin = "http://127.0.0.1:3000";
        try {
          resolvedOrigin = new URL(rawAppUrl).origin;
        } catch {
          resolvedOrigin = "http://127.0.0.1:3000";
        }
        const ensured = await ensureWorkVersionOutboundRef({
          versionId: v.id,
          rawUrl: v.external_url,
          origin: resolvedOrigin,
          now,
        });
        externalJumpRef = ensured.ref;
      } catch {
        // 严格 fail-closed：生成或查询绑定 ref 失败时返回 null，绝不回退通用 /jump?to=
        externalJumpRef = null;
      }
    }

    const coverMeta = v.cover_asset_id ? mediaStatusMap.get(v.cover_asset_id) : undefined;
    const coverAccessible =
      coverMeta !== undefined &&
      !coverMeta.blockedDigest &&
      Boolean(coverMeta.derivedKey) &&
      (coverMeta.status === "ready" || (canSeeUnpublished && coverMeta.status === "pending_review"));

    const modDef = getControlledModule(v.module_key);
    versions.push({
      id: v.id,
      workId: v.work_id,
      label: v.label,
      tagline: v.tagline,
      changeNote: v.change_note,
      ask: v.ask,
      privacyNote: v.privacy_note || modDef?.privacyNote || "",
      runtimeNote: v.runtime_note || modDef?.runtimeNote || "",
      delivery: v.delivery,
      moduleKey: v.module_key,
      moduleBuildVersion: modDef?.buildVersion ?? null,
      manifest: v.manifest ?? {},
      coverAssetId: v.cover_asset_id,
      coverUrl: coverAccessible && v.cover_asset_id ? `/api/work-media/${v.cover_asset_id}` : null,
      coverAlt: v.cover_alt,
      mediaAssetIds: Array.isArray(v.media_asset_ids) ? v.media_asset_ids : [],
      reviewState: v.review_state,
      reviewReason: canSeeUnpublished ? v.review_reason : null,
      reviewedAt: v.reviewed_at ? v.reviewed_at.toISOString() : null,
      revokedAt: v.revoked_at ? v.revoked_at.toISOString() : null,
      revokedReason: v.revoked_reason,
      publishedAt: v.published_at ? v.published_at.toISOString() : null,
      createdBy: v.created_by,
      rightsConfirmed: v.rights_confirmed,
      externalUrl: externalGuard?.allowed || canSeeUnpublished ? v.external_url : null,
      externalHostAscii: v.external_host_ascii,
      externalRequiresLogin: v.external_requires_login,
      externalVerifiedAt: v.external_verified_at ? v.external_verified_at.toISOString() : null,
      externalReputationStatus: v.external_reputation_status,
      externalGuard,
      externalJumpRef,
      version: Number(v.version),
      createdAt: v.created_at.toISOString(),
    });
  }

  let activeVersion: WorkVersionDetailDto | null = null;
  if (params.requestedVersionId) {
    activeVersion = versions.find((v) => v.id === params.requestedVersionId) ?? null;
  }
  if (!activeVersion && work.current_version_id) {
    activeVersion = versions.find((v) => v.id === work.current_version_id) ?? null;
  }
  if (!activeVersion && canSeeUnpublished) {
    activeVersion = versions[0] ?? null;
  }

  const moduleControlState = activeVersion?.moduleKey
    ? await isModuleControlDisabled(pool, "module", activeVersion.moduleKey)
    : { disabled: false, reason: null };

  const allowedActions = computeWorkAllowedActions({
    features,
    actor: params.actor,
    topicAuthorId: work.topic_author_id,
    workDisplayStatus: work.display_status,
    activeVersion: activeVersion
      ? {
          delivery: activeVersion.delivery,
          moduleKey: activeVersion.moduleKey,
          reviewState: activeVersion.reviewState,
          createdBy: activeVersion.createdBy,
        }
      : null,
    moduleDisabled: moduleControlState.disabled,
    externalGuard: activeVersion?.externalGuard ?? null,
    hasCategoryReviewScope: hasModScope,
  });

  const activeHasReadyMedia = Boolean(
    activeVersion &&
      ((activeVersion.coverAssetId &&
        mediaStatusMap.get(activeVersion.coverAssetId)?.status === "ready" &&
        !mediaStatusMap.get(activeVersion.coverAssetId)?.blockedDigest) ||
        activeVersion.mediaAssetIds.some((id) => {
          const m = mediaStatusMap.get(id);
          return m && m.status === "ready" && !m.blockedDigest;
        })),
  );

  const badges = buildWorkSecurityBadges({
    delivery: activeVersion?.delivery ?? "intro_only",
    hasApprovedReadyImages: activeHasReadyMedia,
    externalGuard: activeVersion?.externalGuard ?? null,
  });

  const isFeaturedActive =
    features.workFeatured &&
    work.featured &&
    (!work.featured_until || work.featured_until.getTime() > now.getTime());

  return {
    id: work.id,
    topicId: work.topic_id,
    topicTitle: work.topic_title,
    categoryId: work.category_id,
    categorySlug: work.category_slug,
    categoryName: work.category_name,
    author: {
      id: work.topic_author_id,
      username: work.author_username,
      displayName: work.author_display_name,
    },
    kind: work.kind,
    displayStatus: work.display_status,
    currentVersionId: work.current_version_id,
    featured: isFeaturedActive,
    featuredUntil: work.featured_until ? work.featured_until.toISOString() : null,
    featuredNote: isFeaturedActive ? work.featured_note : null,
    disabledReason: work.disabled_reason,
    revision: Number(work.revision),
    activeVersion,
    versions,
    allowedActions,
    badges,
    moduleControl: {
      moduleKey: activeVersion?.moduleKey ?? null,
      disabled: moduleControlState.disabled,
      reason: moduleControlState.reason,
    },
    features,
    updatedAt: work.updated_at.toISOString(),
  };
}

/**
 * 管理员更新作品精选或停用状态（PATCH /api/works/[id]）。
 */
export async function patchWorkAdminState(params: {
  workId: string;
  actor: AuthActor;
  requestId: string;
  featured?: boolean;
  featuredUntil?: string | null;
  featuredNote?: string | null;
  displayStatus?: "published" | "paused" | "disabled";
  disabledReason?: string | null;
  now?: Date;
}): Promise<{
  id: string;
  displayStatus: WorkDisplayStatus;
  featured: boolean;
  featuredUntil: string | null;
  featuredNote: string | null;
  revision: number;
}> {
  const now = params.now ?? new Date();
  const isGlobalAdmin =
    (params.actor.role === "admin" || params.actor.role === "owner") && Boolean(params.actor.mfaEnabled);

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    const features = await getWorksFeatures({ client });
    if (!features.works) {
      throw new AppError("FORBIDDEN", { message: "作品功能当前未启用" });
    }

    const wRes = await client.query<{
      id: string;
      topic_id: string;
      category_id: string;
      display_status: WorkDisplayStatus;
      current_version_id: string | null;
      featured: boolean;
      featured_until: Date | null;
      featured_note: string | null;
      revision: string;
    }>(
      `SELECT w."id"::text, w."topic_id"::text, t."category_id"::text,
              w."display_status", w."current_version_id"::text,
              w."featured", w."featured_until", w."featured_note", w."revision"::text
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

    const hasModScope =
      params.actor.role === "moderator" && Boolean(params.actor.mfaEnabled)
        ? await hasModeratorCategoryReviewScope(client, params.actor.id, work.category_id, now)
        : false;

    if (params.featured !== undefined && !isGlobalAdmin) {
      throw new AppError("FORBIDDEN", { message: "仅管理员或所有者可设置作品精选" });
    }
    if (params.displayStatus !== undefined && !isGlobalAdmin && !hasModScope) {
      throw new AppError("FORBIDDEN", { message: "无权调整该作品的运行或停用状态" });
    }

    let nextStatus = work.display_status;
    let nextCurrentVersionId = work.current_version_id;
    let nextFeatured = work.featured;
    let nextFeaturedUntil = work.featured_until;
    let nextFeaturedNote = work.featured_note;
    let nextDisabledReason: string | null = null;
    let nextDisabledAt: Date | null = null;
    let nextDisabledBy: string | null = null;

    if (params.featured !== undefined) {
      if (params.featured) {
        if (!features.workFeatured) {
          throw new AppError("FORBIDDEN", { message: "站点精选开关当前未启用" });
        }
        if (work.display_status !== "published" || !work.current_version_id) {
          throw new AppError("VERSION_CONFLICT", { message: "仅已公开发布的作品可设为精选" });
        }
        // 全站至多 1 条生效精选，设为精选时自动取消其他作品的精选标记
        await client.query(
          `UPDATE "works"
           SET "featured" = false, "updated_at" = $2
           WHERE "featured" = true AND "id" <> $1`,
          [work.id, now],
        );
        nextFeatured = true;
        nextFeaturedUntil = params.featuredUntil ? new Date(params.featuredUntil) : null;
        nextFeaturedNote = params.featuredNote?.trim() || null;
      } else {
        nextFeatured = false;
        nextFeaturedUntil = null;
        nextFeaturedNote = null;
      }
    }

    if (params.displayStatus !== undefined) {
      if (params.displayStatus === "disabled") {
        nextStatus = "disabled";
        nextFeatured = false;
        nextFeaturedUntil = null;
        nextDisabledReason = params.disabledReason?.trim() || "管理员应急停用";
        nextDisabledAt = now;
        nextDisabledBy = params.actor.id;
      } else if (params.displayStatus === "paused") {
        nextStatus = "paused";
        nextFeatured = false;
        nextDisabledReason = params.disabledReason?.trim() || "已暂停运行，保留讨论";
        nextDisabledAt = now;
        nextDisabledBy = params.actor.id;
      } else if (params.displayStatus === "published") {
        if (!nextCurrentVersionId) {
          throw new AppError("VERSION_CONFLICT", {
            message: "该作品当前无有效的已过审版本，不能直接恢复发布，请重新审核有效版本",
          });
        }
        // 核验当前指针版本仍为 approved（绝不恢复 revoked 版本）
        const vCheck = await client.query<{ review_state: string }>(
          `SELECT "review_state" FROM "work_versions" WHERE "id" = $1`,
          [nextCurrentVersionId],
        );
        if (vCheck.rows[0]?.review_state !== "approved") {
          nextCurrentVersionId = null;
          throw new AppError("VERSION_CONFLICT", {
            message: "关联版本非已过审状态，禁止绕过复审直接恢复",
          });
        }
        nextStatus = "published";
      }
    }

    const upd = await client.query<{ revision: string }>(
      `UPDATE "works"
       SET "display_status" = $2,
           "current_version_id" = $3,
           "featured" = $4,
           "featured_until" = $5,
           "featured_note" = $6,
           "disabled_reason" = COALESCE($7, "disabled_reason"),
           "disabled_at" = COALESCE($8, "disabled_at"),
           "disabled_by" = COALESCE($9, "disabled_by"),
           "revision" = "revision" + 1,
           "version" = "version" + 1,
           "updated_at" = $10
       WHERE "id" = $1
       RETURNING "revision"::text`,
      [
        work.id,
        nextStatus,
        nextCurrentVersionId,
        nextFeatured,
        nextFeaturedUntil,
        nextFeaturedNote,
        nextDisabledReason,
        nextDisabledAt,
        nextDisabledBy,
        now,
      ],
    );

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: "work.patch_admin_state",
      target: `work:${work.id}`,
      reason: params.disabledReason ?? params.featuredNote ?? "更新作品展示状态",
      maskedDiff: {
        beforeStatus: work.display_status,
        afterStatus: nextStatus,
        featured: nextFeatured,
      },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    return {
      id: work.id,
      displayStatus: nextStatus,
      featured: nextFeatured,
      featuredUntil: nextFeaturedUntil ? nextFeaturedUntil.toISOString() : null,
      featuredNote: nextFeaturedNote,
      revision: Number(upd.rows[0]!.revision),
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface AdminWorksQueueRow {
  workId: string;
  versionId: string;
  topicId: string;
  topicTitle: string;
  categoryId: string;
  categoryName: string;
  authorId: string;
  createdBy: string;
  authorUsername: string;
  kind: WorkKind;
  label: string;
  version: number;
  workRevision: number;
  displayStatus: WorkDisplayStatus;
  workDisplayStatus: WorkDisplayStatus;
  featured: boolean;
  featuredUntil: string | null;
  featuredNote: string | null;
  /** 后台 5 列：1. 文件检测 */
  fileScan: {
    status: string;
    engine: string | null;
    dbUpdatedAt: string | null;
    failureCategory: string | null;
    failureReason: string | null;
    retryCount: number;
    mediaCount: number;
    readyPreviews: Array<{ id: string; alt: string; status: string }>;
    totalAssets: number;
    readyCount: number;
    pendingReviewCount: number;
    pendingOrUnavailableCount: number;
    blockedOrInfectedCount: number;
    summary: string;
    latestEngine: string | null;
    latestDbUpdatedAt: string | null;
    latestScannedAt: string | null;
    nextRetryAt: string | null;
  };
  /** 后台 5 列：2. 内容审核 */
  contentReview: {
    state: WorkReviewState;
    reviewer: string | null;
    reason: string | null;
    reviewState: WorkReviewState;
    reviewReason: string | null;
    reviewerId: string | null;
    reviewedAt: string | null;
    rightsConfirmed: boolean;
  };
  /** 后台 5 列：3. 访问方式 */
  accessMode: {
    delivery: WorkDelivery;
    moduleKey: ControlledModuleKey | null;
    externalHost: string | null;
    externalHostAscii: string | null;
    externalUrl: string | null;
    externalRequiresLogin: boolean;
  };
  /** 后台 5 列：4. 外链信誉 */
  externalReputation: {
    status: string;
    label: string;
    verifiedAt: string | null;
    expiresAt: string | null;
  };
  /** 后台 5 列：5. 最近复核 */
  lastReviewedAt: string | null;
  createdAt: string;
}

/**
 * 后台审核队列（严格分 5 列：文件检测 / 内容审核 / 访问方式 / 外链信誉 / 最近复核）。
 * 支持版主按辖区过滤与管理员全局查看。
 */
export async function listAdminWorksQueue(params: {
  actor: AuthActor;
  reviewState?: WorkReviewState | "all";
  page?: number;
  pageSize?: number;
  now?: Date;
}): Promise<{
  scope: "global" | "moderator";
  categoryIds: string[] | null;
  items: AdminWorksQueueRow[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}> {
  const now = params.now ?? new Date();
  const page = Math.max(1, Math.min(10_000, Math.trunc(params.page ?? 1)));
  const pageSize = Math.max(1, Math.min(50, Math.trunc(params.pageSize ?? 25)));
  const offset = (page - 1) * pageSize;

  if (!params.actor.id || params.actor.role === "guest") {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const isGlobalAdmin = params.actor.role === "admin" || params.actor.role === "owner";
  if (!isGlobalAdmin && params.actor.role !== "moderator") {
    throw new AppError("FORBIDDEN", { message: "无权访问作品审核队列" });
  }
  if (!params.actor.mfaEnabled) {
    throw new AppError("MFA_REQUIRED", { message: "访问作品审核队列必须启用二步验证" });
  }

  const pool = getAppPool();
  let scopedCategoryIds: string[] | null = null;
  if (!isGlobalAdmin) {
    const activeCatIds = await getActiveModeratorCategoryIds(params.actor.id, pool, now);
    // 进一步限定仅包含 review 权限的分类
    const revCatRes = await pool.query<{ category_id: string }>(
      `SELECT "category_id"::text
       FROM "moderator_scopes"
       WHERE "user_id" = $1
         AND "state" = 'active'
         AND "starts_at" <= $2
         AND "ends_at" > $2
         AND "permissions" ? 'review'`,
      [params.actor.id, now],
    );
    scopedCategoryIds = revCatRes.rows
      .map((r) => r.category_id)
      .filter((id) => activeCatIds.includes(id));

    if (scopedCategoryIds.length === 0) {
      return {
        scope: "moderator",
        categoryIds: [],
        items: [],
        page,
        pageSize,
        total: 0,
        hasMore: false,
      };
    }
  }

  const conditions: string[] = [];
  const values: unknown[] = [];

  if (scopedCategoryIds) {
    values.push(scopedCategoryIds);
    conditions.push(`t."category_id" = ANY($${values.length}::bigint[])`);
  }

  if (params.reviewState && params.reviewState !== "all") {
    values.push(params.reviewState);
    conditions.push(`v."review_state" = $${values.length}`);
  } else {
    conditions.push(`v."review_state" IN ('submitted', 'approved', 'paused', 'rejected', 'revoked')`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM "work_versions" v
     INNER JOIN "works" w ON w."id" = v."work_id"
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     ${whereSql}`,
    values,
  );
  const total = Number(countRes.rows[0]?.total ?? "0");

  const queryValues = [...values, pageSize, offset];
  const rowsRes = await pool.query<{
    work_id: string;
    version_id: string;
    topic_id: string;
    topic_title: string;
    category_id: string;
    category_name: string;
    author_id: string;
    author_username: string;
    kind: WorkKind;
    label: string;
    work_revision: string;
    work_display_status: WorkDisplayStatus;
    featured: boolean;
    featured_until: Date | null;
    featured_note: string | null;
    delivery: WorkDelivery;
    module_key: ControlledModuleKey | null;
    external_url: string | null;
    external_host_ascii: string | null;
    external_requires_login: boolean;
    external_verified_at: Date | null;
    external_expires_at: Date | null;
    external_reputation_status: string;
    media_asset_ids: string[];
    cover_asset_id: string | null;
    review_state: WorkReviewState;
    review_reason: string | null;
    reviewer_id: string | null;
    reviewed_at: Date | null;
    rights_confirmed: boolean;
    created_by: string;
    created_at: Date;
  }>(
    `SELECT
       w."id"::text AS work_id,
       v."id"::text AS version_id,
       w."topic_id"::text AS topic_id,
       t."title" AS topic_title,
       t."category_id"::text AS category_id,
       c."name" AS category_name,
       t."author_id"::text AS author_id,
       u."username" AS author_username,
       w."kind",
       v."label",
       w."revision"::text AS work_revision,
       w."display_status" AS work_display_status,
       w."featured",
       w."featured_until",
       w."featured_note",
       v."delivery",
       v."module_key",
       v."external_url",
       v."external_host_ascii",
       v."external_requires_login",
       v."external_verified_at",
       v."external_expires_at",
       v."external_reputation_status",
       v."media_asset_ids",
       v."cover_asset_id"::text,
       v."review_state",
       v."review_reason",
       v."reviewer_id"::text,
       v."reviewed_at",
       v."rights_confirmed",
       v."created_by"::text,
       v."created_at"
     FROM "work_versions" v
     INNER JOIN "works" w ON w."id" = v."work_id"
     INNER JOIN "topics" t ON t."id" = w."topic_id"
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     ${whereSql}
     ORDER BY
       CASE v."review_state" WHEN 'submitted' THEN 0 ELSE 1 END,
       v."updated_at" DESC,
       v."id" DESC
     LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
    queryValues,
  );

  // 批量读取关联媒体扫描状态
  const allMediaIds = new Set<string>();
  for (const r of rowsRes.rows) {
    if (r.cover_asset_id) allMediaIds.add(r.cover_asset_id);
    if (Array.isArray(r.media_asset_ids)) {
      for (const id of r.media_asset_ids) {
        if (typeof id === "string") allMediaIds.add(id);
      }
    }
  }

  const mediaMap = new Map<
    string,
    {
      id: string;
      alt: string;
      status: string;
      scanEngine: string | null;
      scanDbUpdatedAt: Date | null;
      scannedAt: Date | null;
      nextRetryAt: Date | null;
      retryCount: number;
      failureCategory: string | null;
      failureReason: string | null;
      blockedDigest: boolean;
    }
  >();

  if (allMediaIds.size > 0) {
    const mRes = await pool.query<{
      id: string;
      alt: string;
      status: string;
      scan_engine: string | null;
      scan_db_updated_at: Date | null;
      scanned_at: Date | null;
      next_retry_at: Date | null;
      retry_count: number;
      failure_category: string | null;
      failure_reason: string | null;
      blocked_digest: boolean;
    }>(
      `SELECT "id"::text, "alt", "status", "scan_engine", "scan_db_updated_at", "scanned_at",
              "next_retry_at", "retry_count", "failure_category", "failure_reason", "blocked_digest"
       FROM "work_media_assets"
       WHERE "id" = ANY($1::bigint[])`,
      [Array.from(allMediaIds)],
    );
    for (const m of mRes.rows) {
      mediaMap.set(m.id, {
        id: m.id,
        alt: m.alt,
        status: m.status,
        scanEngine: m.scan_engine,
        scanDbUpdatedAt: m.scan_db_updated_at,
        scannedAt: m.scanned_at,
        nextRetryAt: m.next_retry_at,
        retryCount: m.retry_count,
        failureCategory: m.failure_category,
        failureReason: m.failure_reason,
        blockedDigest: m.blocked_digest,
      });
    }
  }

  const items: AdminWorksQueueRow[] = rowsRes.rows.map((r) => {
    const assetIds = Array.from(
      new Set([
        ...(r.cover_asset_id ? [r.cover_asset_id] : []),
        ...(Array.isArray(r.media_asset_ids) ? r.media_asset_ids : []),
      ]),
    );
    let readyCount = 0;
    let pendingReviewCount = 0;
    let pendingOrUnavailableCount = 0;
    let blockedOrInfectedCount = 0;
    let latestEngine: string | null = null;
    let latestDbUpdatedAt: Date | null = null;
    let latestScannedAt: Date | null = null;
    let nextRetryAt: Date | null = null;
    let maxRetryCount = 0;
    let primaryFailureCategory: string | null = null;
    let primaryFailureReason: string | null = null;
    let worstScanStatus = "none";
    const readyPreviews: Array<{ id: string; alt: string; status: string }> = [];

    for (const id of assetIds) {
      const m = mediaMap.get(id);
      if (!m) {
        pendingOrUnavailableCount += 1;
        worstScanStatus = "pending_scan";
        continue;
      }
      maxRetryCount = Math.max(maxRetryCount, m.retryCount);
      if (m.failureCategory && !primaryFailureCategory) {
        primaryFailureCategory = m.failureCategory;
        primaryFailureReason = m.failureReason;
      }
      if (m.blockedDigest || m.status === "infected" || m.status === "rejected_format" || m.status === "disabled") {
        blockedOrInfectedCount += 1;
        worstScanStatus = m.status;
      } else if (m.status === "ready") {
        readyCount += 1;
        readyPreviews.push({ id: m.id, alt: m.alt || "作品派生图", status: "ready" });
        if (worstScanStatus === "none") worstScanStatus = "ready";
      } else if (m.status === "pending_review") {
        pendingReviewCount += 1;
        // 允许审核员在人工复核阶段预览已完成双遍查毒与重编码的派生副本（严禁暴露原件）
        readyPreviews.push({ id: m.id, alt: m.alt || "待人工复核派生图", status: "pending_review" });
        if (worstScanStatus === "none" || worstScanStatus === "ready") worstScanStatus = "pending_review";
      } else {
        pendingOrUnavailableCount += 1;
        if (worstScanStatus === "none" || worstScanStatus === "ready" || worstScanStatus === "pending_review") {
          worstScanStatus = m.status;
        }
      }
      if (m.scannedAt && (!latestScannedAt || m.scannedAt > latestScannedAt)) {
        latestScannedAt = m.scannedAt;
        latestEngine = m.scanEngine;
        latestDbUpdatedAt = m.scanDbUpdatedAt;
      }
      if (m.nextRetryAt && (!nextRetryAt || m.nextRetryAt < nextRetryAt)) {
        nextRetryAt = m.nextRetryAt;
      }
    }

    const fileScanSummary =
      assetIds.length === 0
        ? "无图片附件"
        : blockedOrInfectedCount > 0
          ? `存在 ${blockedOrInfectedCount} 项拦截/命中资产（不可通过）`
          : pendingOrUnavailableCount > 0
            ? `仍有 ${pendingOrUnavailableCount} 项待检测或扫描暂不可用`
            : pendingReviewCount > 0
              ? `全部 ${assetIds.length} 项图片检测未发现已知威胁，待人工复核`
              : `全部 ${readyCount} 项图片检测与复核已通过`;

    const extLabel =
      r.delivery !== "external_web"
        ? "不适用（站内模式）"
        : r.external_reputation_status === "flagged"
          ? "已标记风险"
          : r.external_expires_at && r.external_expires_at.getTime() <= now.getTime()
            ? "复核已过期（入口已暂停）"
            : UNVERIFIED_REPUTATION_LABEL;

    const workRev = Number(r.work_revision);
    return {
      workId: r.work_id,
      versionId: r.version_id,
      topicId: r.topic_id,
      topicTitle: r.topic_title,
      categoryId: r.category_id,
      categoryName: r.category_name,
      authorId: r.author_id,
      createdBy: r.created_by,
      authorUsername: r.author_username,
      kind: r.kind,
      label: r.label,
      version: workRev,
      workRevision: workRev,
      displayStatus: r.work_display_status,
      workDisplayStatus: r.work_display_status,
      featured: r.featured,
      featuredUntil: r.featured_until ? r.featured_until.toISOString() : null,
      featuredNote: r.featured_note,
      fileScan: {
        status: worstScanStatus,
        engine: latestEngine,
        dbUpdatedAt: latestDbUpdatedAt ? latestDbUpdatedAt.toISOString() : null,
        failureCategory: primaryFailureCategory,
        failureReason: primaryFailureReason,
        retryCount: maxRetryCount,
        mediaCount: assetIds.length,
        readyPreviews,
        totalAssets: assetIds.length,
        readyCount,
        pendingReviewCount,
        pendingOrUnavailableCount,
        blockedOrInfectedCount,
        summary: fileScanSummary,
        latestEngine,
        latestDbUpdatedAt: latestDbUpdatedAt ? latestDbUpdatedAt.toISOString() : null,
        latestScannedAt: latestScannedAt ? latestScannedAt.toISOString() : null,
        nextRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null,
      },
      contentReview: {
        state: r.review_state,
        reviewer: r.reviewer_id,
        reason: r.review_reason,
        reviewState: r.review_state,
        reviewReason: r.review_reason,
        reviewerId: r.reviewer_id,
        reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
        rightsConfirmed: r.rights_confirmed,
      },
      accessMode: {
        delivery: r.delivery,
        moduleKey: r.module_key,
        externalHost: r.external_host_ascii,
        externalHostAscii: r.external_host_ascii,
        externalUrl: r.external_url,
        externalRequiresLogin: r.external_requires_login,
      },
      externalReputation: {
        status: r.delivery === "external_web" ? r.external_reputation_status : "not_applicable",
        label: extLabel,
        verifiedAt: r.external_verified_at ? r.external_verified_at.toISOString() : null,
        expiresAt: r.external_expires_at ? r.external_expires_at.toISOString() : null,
      },
      lastReviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    };
  });

  return {
    scope: isGlobalAdmin ? "global" : "moderator",
    categoryIds: scopedCategoryIds,
    items,
    page,
    pageSize,
    total,
    hasMore: offset + items.length < total,
  };
}

/**
 * 管理员应急停用/恢复视图（GET /api/admin/works/controls）。
 */
export async function listWorkControlsSnapshot(): Promise<{
  features: WorksFeaturesSnapshot;
  featureNote: string;
  controls: Array<{
    id: string;
    scope: "module" | "domain" | "digest";
    targetKey: string;
    enabled: boolean;
    reason: string;
    updatedBy: string | null;
    updatedAt: string;
  }>;
  disabledWorks: Array<{
    id: string;
    topicId: string;
    displayStatus: WorkDisplayStatus;
    disabledReason: string | null;
    disabledAt: string | null;
  }>;
}> {
  const pool = getAppPool();
  const [features, ctrlRes, workRes] = await Promise.all([
    getWorksFeatures({ bypassCache: true }),
    pool.query<{
      id: string;
      scope: "module" | "domain" | "digest";
      target_key: string;
      enabled: boolean;
      reason: string;
      updated_by: string | null;
      updated_at: Date;
    }>(
      `SELECT "id"::text, "scope", "target_key", "enabled", "reason", "updated_by"::text, "updated_at"
       FROM "work_module_controls"
       ORDER BY "updated_at" DESC, "id" DESC
       LIMIT 200`,
    ),
    pool.query<{
      id: string;
      topic_id: string;
      display_status: WorkDisplayStatus;
      disabled_reason: string | null;
      disabled_at: Date | null;
    }>(
      `SELECT "id"::text, "topic_id"::text, "display_status", "disabled_reason", "disabled_at"
       FROM "works"
       WHERE "display_status" IN ('disabled', 'paused')
       ORDER BY "updated_at" DESC
       LIMIT 100`,
    ),
  ]);

  return {
    features,
    featureNote:
      "全局功能开关（works / workSubmissions / workRuntime / workFeatured / workSampleGallery / workImageUpload）在站点设置 features 分区管理；本页应急控制按作品、受控模块、外链域名与图片摘要实时生效，不依赖发版。",
    controls: ctrlRes.rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      targetKey: r.target_key,
      enabled: r.enabled,
      reason: r.reason,
      updatedBy: r.updated_by,
      updatedAt: r.updated_at.toISOString(),
    })),
    disabledWorks: workRes.rows.map((w) => ({
      id: w.id,
      topicId: w.topic_id,
      displayStatus: w.display_status,
      disabledReason: w.disabled_reason,
      disabledAt: w.disabled_at ? w.disabled_at.toISOString() : null,
    })),
  };
}

/**
 * 管理员应急停用/恢复指定作品、受控模块、域名或图片摘要（POST /api/admin/works/controls）。
 */
export async function applyWorkEmergencyControl(params: {
  actor: AuthActor;
  scope: "work" | "module" | "domain" | "digest";
  targetKey: string;
  enabled: boolean;
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<{
  scope: "work" | "module" | "domain" | "digest";
  targetKey: string;
  enabled: boolean;
  affectedCount: number;
}> {
  const now = params.now ?? new Date();
  const isGlobalAdmin =
    (params.actor.role === "admin" || params.actor.role === "owner") && Boolean(params.actor.mfaEnabled);
  if (!isGlobalAdmin) {
    throw new AppError("FORBIDDEN", { message: "仅已启用二步验证的管理员或所有者可执行作品应急控制" });
  }

  const trimmedKey = params.targetKey.trim();
  const reason = params.reason.trim() || (params.enabled ? "管理员恢复启用" : "管理员应急停用");

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");
    let normalizedKey = trimmedKey;
    let affectedCount = 0;

    if (params.scope === "work") {
      if (!/^[1-9][0-9]*$/.test(trimmedKey)) {
        throw new AppError("VALIDATION_ERROR", { message: "作品 ID 格式无效" });
      }
      const wRes = await client.query<{
        id: string;
        current_version_id: string | null;
        display_status: WorkDisplayStatus;
      }>(
        `SELECT "id"::text, "current_version_id"::text, "display_status"
         FROM "works"
         WHERE "id" = $1
         FOR UPDATE`,
        [trimmedKey],
      );
      const work = wRes.rows[0];
      if (!work) {
        throw new AppError("NOT_FOUND", { message: "目标作品不存在" });
      }
      if (!params.enabled) {
        await client.query(
          `UPDATE "works"
           SET "display_status" = 'disabled',
               "featured" = false,
               "disabled_reason" = $2,
               "disabled_at" = $3,
               "disabled_by" = $4,
               "revision" = "revision" + 1,
               "version" = "version" + 1,
               "updated_at" = $3
           WHERE "id" = $1`,
          [work.id, reason, now, params.actor.id],
        );
      } else {
        // 恢复时仅当存在 approved 的 current_version_id 才回到 published，否则回到 paused，绝不激活已撤销版本
        let nextStatus: WorkDisplayStatus = "paused";
        if (work.current_version_id) {
          const vRes = await client.query<{ review_state: string }>(
            `SELECT "review_state" FROM "work_versions" WHERE "id" = $1`,
            [work.current_version_id],
          );
          if (vRes.rows[0]?.review_state === "approved") {
            nextStatus = "published";
          }
        }
        await client.query(
          `UPDATE "works"
           SET "display_status" = $2,
               "disabled_reason" = NULL,
               "disabled_at" = NULL,
               "disabled_by" = NULL,
               "revision" = "revision" + 1,
               "version" = "version" + 1,
               "updated_at" = $3
           WHERE "id" = $1`,
          [work.id, nextStatus, now],
        );
      }
      affectedCount = 1;
    } else {
      if (params.scope === "module") {
        if (!Object.prototype.hasOwnProperty.call(CONTROLLED_MODULES, trimmedKey)) {
          throw new AppError("VALIDATION_ERROR", { message: `未知受控模块标识：${trimmedKey}` });
        }
      } else if (params.scope === "domain") {
        normalizedKey = trimmedKey.toLowerCase().replace(/\.$/, "");
        if (!/^[a-z0-9.-]{3,253}$/.test(normalizedKey) || !normalizedKey.includes(".")) {
          throw new AppError("VALIDATION_ERROR", { message: "域名格式无效" });
        }
      } else if (params.scope === "digest") {
        normalizedKey = trimmedKey.toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(normalizedKey)) {
          throw new AppError("VALIDATION_ERROR", { message: "图片摘要必须为 64 位小写 SHA-256 十六进制字符串" });
        }
      }

      await client.query(
        `INSERT INTO "work_module_controls" ("scope", "target_key", "enabled", "reason", "updated_by", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $5, $6, $6)
         ON CONFLICT ("scope", "target_key") DO UPDATE
           SET "enabled" = EXCLUDED."enabled",
               "reason" = EXCLUDED."reason",
               "updated_by" = EXCLUDED."updated_by",
               "version" = "work_module_controls"."version" + 1,
               "updated_at" = EXCLUDED."updated_at"`,
        [params.scope, normalizedKey, params.enabled, reason, params.actor.id, now],
      );
      affectedCount = 1;

      if (params.scope === "digest") {
        if (!params.enabled) {
          const upd = await client.query(
            `UPDATE "work_media_assets"
             SET "blocked_digest" = true,
                 "status" = 'disabled',
                 "review_state" = 'disabled',
                 "failure_category" = 'policy_rejected',
                 "failure_reason" = $2,
                 "updated_at" = $3
             WHERE "digest" = $1 OR "derived_digest" = $1`,
            [normalizedKey, reason, now],
          );
          affectedCount += upd.rowCount ?? 0;
        } else {
          // 解除摘要拉黑后不直接恢复 ready，回到待检或待复核以遵循安全复核原则
          const upd = await client.query(
            `UPDATE "work_media_assets"
             SET "blocked_digest" = false,
                 "status" = 'pending_scan',
                 "review_state" = 'pending',
                 "failure_category" = NULL,
                 "failure_reason" = NULL,
                 "updated_at" = $2
             WHERE ("digest" = $1 OR "derived_digest" = $1) AND "blocked_digest" = true`,
            [normalizedKey, now],
          );
          affectedCount += upd.rowCount ?? 0;
        }
      }
    }

    await writeAdminAudit(client, {
      actorId: params.actor.id,
      action: `work.control.${params.scope}`,
      target: `${params.scope}:${normalizedKey}`,
      reason,
      maskedDiff: { scope: params.scope, targetKey: normalizedKey, enabled: params.enabled, affectedCount },
      requestId: params.requestId,
      result: "ok",
    });

    await client.query("COMMIT");
    clearRuntimeSettingsCache("features");
    return {
      scope: params.scope,
      targetKey: normalizedKey,
      enabled: params.enabled,
      affectedCount,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 上传作品图片至私有隔离区（work-quarantine/），严格校验开关与格式，写入 outbox('work_media.scan')。
 */
export async function uploadWorkMediaToQuarantine(params: {
  ownerId: string;
  workId?: string | null;
  purpose: "cover" | "step";
  originalFilename: string;
  declaredMime: string;
  alt?: string;
  rawBuffer: Buffer;
  storage?: WorkMediaStorage;
  now?: Date;
}): Promise<{
  id: string;
  status: "pending_scan";
  purpose: "cover" | "step";
  bytes: number;
  digest: string;
  message: string;
}> {
  const now = params.now ?? new Date();
  const storage = params.storage ?? new LocalWorkMediaStorage();

  const features = await getWorksFeatures({ bypassCache: true });
  if (!features.works || !features.workImageUpload) {
    throw new AppError("FORBIDDEN", {
      message: "站点当前未开放作品图片上传，请使用纯文字步骤或平台受控模块",
    });
  }

  if (params.rawBuffer.byteLength === 0) {
    throw new AppError("VALIDATION_ERROR", { message: "上传文件不能为空" });
  }
  if (params.rawBuffer.byteLength > MAX_WORK_MEDIA_BYTES) {
    throw new AppError("TOO_LARGE", {
      message: "单张作品图片大小不能超过 5 MiB",
      details: { maxBytes: MAX_WORK_MEDIA_BYTES },
    });
  }

  const precheck = precheckWorkMediaBuffer({
    buffer: params.rawBuffer,
    declaredMime: params.declaredMime,
    originalFilename: params.originalFilename,
  });
  if (!precheck.ok) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: precheck.reason,
      details: { failureCategory: "replace_file" },
    });
  }

  const ext = precheck.format === "jpeg" ? "jpg" : precheck.format;
  const quarantineKey = generateWorkMediaKey("quarantine", ext, now);
  const safeFilename = params.originalFilename
    .replace(/[\u0000-\u001f\u007f/\\]+/g, "_")
    .trim()
    .slice(0, 120) || `upload.${ext}`;
  const safeAlt = (params.alt ?? "").trim().slice(0, 120);

  const client = await getAppPool().connect();
  let writtenToDisk = false;
  try {
    await client.query("BEGIN");

    // 若指定 workId，校验作品归属
    if (params.workId) {
      const wRes = await client.query<{ author_id: string }>(
        `SELECT t."author_id"::text
         FROM "works" w
         INNER JOIN "topics" t ON t."id" = w."topic_id"
         WHERE w."id" = $1`,
        [params.workId],
      );
      if (!wRes.rows[0]) {
        throw new AppError("NOT_FOUND", { message: "关联作品不存在" });
      }
      if (wRes.rows[0].author_id !== params.ownerId) {
        throw new AppError("FORBIDDEN", { message: "无权向他人作品上传图片素材" });
      }
    }

    // 校验原件摘要是否已被管理员拉黑
    const digestBlock = await client.query<{ reason: string }>(
      `SELECT "reason"
       FROM "work_module_controls"
       WHERE "scope" = 'digest' AND "target_key" = $1 AND "enabled" = false
       LIMIT 1`,
      [precheck.digest],
    );
    if (digestBlock.rows.length > 0) {
      throw new AppError("FORBIDDEN", {
        message: digestBlock.rows[0]?.reason || "该图片已被安全策略拒绝接收，请更换图片",
      });
    }

    // 写入私有隔离区（绝不放 public/ 或常规 uploads/）
    await storage.putQuarantine(quarantineKey, params.rawBuffer);
    writtenToDisk = true;

    const ins = await client.query<{ id: string }>(
      `INSERT INTO "work_media_assets"
         ("owner_id", "work_id", "purpose", "original_filename", "declared_mime",
          "detected_mime", "quarantine_key", "bytes", "digest", "alt",
          "status", "review_state", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending_scan', 'pending', $11, $11)
       RETURNING "id"::text`,
      [
        params.ownerId,
        params.workId ?? null,
        params.purpose,
        safeFilename,
        precheck.mime,
        precheck.mime,
        quarantineKey,
        String(params.rawBuffer.byteLength),
        precheck.digest,
        safeAlt,
        now,
      ],
    );
    const assetId = ins.rows[0]!.id;

    // 入队 outbox 异步扫描任务（绝不在此直接标记 ready）
    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'work_media.scan', $2, 1, $3::jsonb, 'pending', 0, $4)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        `work_media.scan:${assetId}:v1`,
        assetId,
        JSON.stringify({ assetId, ownerId: params.ownerId, workId: params.workId ?? null }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: assetId,
      status: "pending_scan",
      purpose: params.purpose,
      bytes: params.rawBuffer.byteLength,
      digest: precheck.digest,
      message: "图片已写入私有隔离区并进入安全检测队列，通过查毒与复核后方可展示",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (writtenToDisk) {
      await storage.deleteQuarantine(quarantineKey).catch(() => undefined);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 受控读取作品派生图片（严禁输出隔离区原件；未过审仅上传者与审核员可见，已过审公开只读）。
 */
export async function readDerivedWorkMediaAsset(params: {
  assetId: string;
  actor: AuthActor;
  storage?: WorkMediaStorage;
  now?: Date;
}): Promise<{
  buffer: Buffer;
  mime: string;
  digest: string;
  isPublic: boolean;
}> {
  const now = params.now ?? new Date();
  const storage = params.storage ?? new LocalWorkMediaStorage();
  const pool = getAppPool();

  const res = await pool.query<{
    id: string;
    owner_id: string;
    work_id: string | null;
    detected_mime: string | null;
    derived_key: string | null;
    derived_digest: string | null;
    status: string;
    review_state: string;
    blocked_digest: boolean;
    failure_category: WorkMediaFailureCategoryDb | null;
  }>(
    `SELECT "id"::text, "owner_id"::text, "work_id"::text, "detected_mime",
            "derived_key", "derived_digest", "status", "review_state",
            "blocked_digest", "failure_category"
     FROM "work_media_assets"
     WHERE "id" = $1`,
    [params.assetId],
  );
  const asset = res.rows[0];
  if (!asset || asset.status === "deleted" || asset.blocked_digest) {
    throw new AppError("NOT_FOUND", { message: "作品图片资源不存在或不可访问" });
  }

  // 绝不输出隔离区原件：没有 derived_key 一律拒绝
  if (!asset.derived_key || !asset.derived_digest) {
    const ui = mapFailureCategoryToUi(asset.failure_category);
    throw new AppError("NOT_FOUND", {
      message: ui.label ? `图片尚未生成安全展示副本（${ui.label}）` : "图片尚未完成安全处理",
    });
  }

  const isGlobalAdmin =
    (params.actor.role === "admin" || params.actor.role === "owner") && Boolean(params.actor.mfaEnabled);
  const isOwner = Boolean(params.actor.id && params.actor.id === asset.owner_id);
  let isScopedReviewer = false;
  if (!isGlobalAdmin && !isOwner && params.actor.role === "moderator" && params.actor.mfaEnabled && asset.work_id) {
    const catRes = await pool.query<{ category_id: string }>(
      `SELECT t."category_id"::text
       FROM "works" w
       INNER JOIN "topics" t ON t."id" = w."topic_id"
       WHERE w."id" = $1`,
      [asset.work_id],
    );
    if (catRes.rows[0]) {
      isScopedReviewer = await hasModeratorCategoryReviewScope(
        pool,
        params.actor.id,
        catRes.rows[0].category_id,
        now,
      );
    }
  }

  const isAssetApprovedReady = asset.status === "ready" && asset.review_state === "approved";
  let hasPublicParent = false;
  if (isAssetApprovedReady && asset.work_id) {
    const visRes = await pool.query<{ visible: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM "works" w
         INNER JOIN "topics" t ON t."id" = w."topic_id"
         INNER JOIN "work_versions" v ON v."work_id" = w."id"
         WHERE w."id" = $1
           AND w."display_status" = 'published'
           AND t."status" IN ('published', 'locked')
           AND v."review_state" = 'approved'
           AND v."revoked_at" IS NULL
           AND (
             v."cover_asset_id" = $2::bigint
             OR COALESCE(v."media_asset_ids", '[]'::jsonb) ? $3::text
           )
       ) AS visible`,
      [asset.work_id, asset.id, asset.id],
    );
    hasPublicParent = Boolean(visRes.rows[0]?.visible);
  }

  const isPublicReady = isAssetApprovedReady && hasPublicParent;
  const isAuthorizedPreview =
    (asset.status === "pending_review" || isAssetApprovedReady) &&
    (isOwner || isGlobalAdmin || isScopedReviewer);

  if (!isPublicReady && !isAuthorizedPreview) {
    throw new AppError("FORBIDDEN", { message: "无权访问尚未公开或已下架的作品图片副本" });
  }

  const buffer = await storage.getDerived(asset.derived_key);
  if (!buffer) {
    throw new AppError("NOT_FOUND", { message: "作品图片派生副本已失效" });
  }

  const mime =
    asset.derived_key.endsWith(".png")
      ? "image/png"
      : asset.derived_key.endsWith(".webp")
        ? "image/webp"
        : (asset.detected_mime || "image/webp");

  return {
    buffer,
    mime,
    digest: asset.derived_digest,
    isPublic: isPublicReady,
  };
}

/**
 * 作品图片所有者删除未发布占用的素材（释放隔离区与派生副本）。
 */
export async function deleteUnusedWorkMediaAsset(params: {
  assetId: string;
  actor: AuthActor;
  storage?: WorkMediaStorage;
  now?: Date;
}): Promise<{ id: string; status: "deleted" }> {
  const now = params.now ?? new Date();
  const storage = params.storage ?? new LocalWorkMediaStorage();
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const isGlobalAdmin =
    (params.actor.role === "admin" || params.actor.role === "owner") && Boolean(params.actor.mfaEnabled);

  const client = await getAppPool().connect();
  let quarantineKey: string | null = null;
  let derivedKey: string | null = null;
  try {
    await client.query("BEGIN");
    const res = await client.query<{
      id: string;
      owner_id: string;
      quarantine_key: string;
      derived_key: string | null;
      status: string;
    }>(
      `SELECT "id"::text, "owner_id"::text, "quarantine_key", "derived_key", "status"
       FROM "work_media_assets"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.assetId],
    );
    const asset = res.rows[0];
    if (!asset || asset.status === "deleted") {
      throw new AppError("NOT_FOUND", { message: "作品图片不存在" });
    }
    if (asset.owner_id !== params.actor.id && !isGlobalAdmin) {
      throw new AppError("FORBIDDEN", { message: "仅上传者本人或管理员可删除该图片" });
    }

    // 检查是否被已提交或已发布版本引用
    const refRes = await client.query<{ id: string }>(
      `SELECT "id"::text
       FROM "work_versions"
       WHERE "review_state" IN ('submitted', 'approved')
         AND ("cover_asset_id" = $1 OR "media_asset_ids" ? $2)
       LIMIT 1`,
      [asset.id, asset.id],
    );
    if (refRes.rows.length > 0) {
      throw new AppError("VERSION_CONFLICT", {
        message: "该图片已被待审或已发布的作品版本引用，不可删除",
      });
    }

    await client.query(
      `UPDATE "work_media_assets"
       SET "status" = 'deleted', "updated_at" = $2
       WHERE "id" = $1`,
      [asset.id, now],
    );
    quarantineKey = asset.quarantine_key;
    derivedKey = asset.derived_key;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  if (quarantineKey) {
    await storage.deleteQuarantine(quarantineKey).catch(() => undefined);
  }
  if (derivedKey) {
    await storage.deleteDerived(derivedKey).catch(() => undefined);
  }

  return { id: params.assetId, status: "deleted" };
}

/** 仅供版本模块复用：计算单版本附件配额上限（<= 9 张且原件总计 <= 25 MiB） */
export async function validateVersionMediaAssetsInTx(
  client: PoolClient | DbQueryable,
  params: {
    ownerId: string;
    workId?: string | null;
    coverAssetId?: string | null;
    mediaAssetIds?: readonly string[];
    requireTechnicalPass?: boolean;
  },
): Promise<{
  uniqueAssetIds: string[];
  rows: Array<{
    id: string;
    ownerId: string;
    workId: string | null;
    bytes: number;
    status: string;
    reviewState: string;
    blockedDigest: boolean;
    scannedAt: Date | null;
    derivedKey: string | null;
    derivedDigest: string | null;
    scanResult: string | null;
  }>;
}> {
  const uniqueAssetIds = Array.from(
    new Set([
      ...(params.coverAssetId ? [params.coverAssetId] : []),
      ...(params.mediaAssetIds ?? []),
    ]),
  );

  if (uniqueAssetIds.length > 9) {
    throw new AppError("VALIDATION_ERROR", {
      message: "单个作品版本最多包含 9 张图片（含封面）",
    });
  }
  if (uniqueAssetIds.length === 0) {
    return { uniqueAssetIds: [], rows: [] };
  }

  const res = await client.query<{
    id: string;
    owner_id: string;
    work_id: string | null;
    bytes: string;
    status: string;
    review_state: string;
    blocked_digest: boolean;
    scanned_at: Date | null;
    derived_key: string | null;
    derived_digest: string | null;
    scan_result: string | null;
  }>(
    `SELECT "id"::text, "owner_id"::text, "work_id"::text, "bytes"::text,
            "status", "review_state", "blocked_digest", "scanned_at",
            "derived_key", "derived_digest", "scan_result"
     FROM "work_media_assets"
     WHERE "id" = ANY($1::bigint[])`,
    [uniqueAssetIds],
  );

  if (res.rows.length !== uniqueAssetIds.length) {
    throw new AppError("VALIDATION_ERROR", {
      message: "包含不存在的作品图片资产 ID（历史普通论坛附件不可直接复用为作品图片）",
    });
  }

  let totalBytes = 0;
  const rows = res.rows.map((r) => {
    const bytes = Number(r.bytes);
    totalBytes += bytes;
    return {
      id: r.id,
      ownerId: r.owner_id,
      workId: r.work_id,
      bytes,
      status: r.status,
      reviewState: r.review_state,
      blockedDigest: r.blocked_digest,
      scannedAt: r.scanned_at,
      derivedKey: r.derived_key,
      derivedDigest: r.derived_digest,
      scanResult: r.scan_result,
    };
  });

  if (totalBytes > 25 * 1024 * 1024) {
    throw new AppError("TOO_LARGE", {
      message: "单个作品版本的图片总大小不能超过 25 MiB",
    });
  }

  for (const row of rows) {
    if (row.ownerId !== params.ownerId) {
      throw new AppError("FORBIDDEN", {
        message: `无权引用非本人上传的作品图片 ${row.id}`,
      });
    }
    if (params.workId && row.workId && row.workId !== params.workId) {
      throw new AppError("FORBIDDEN", {
        message: `作品图片 ${row.id} 已归属其他作品`,
      });
    }
    if (row.blockedDigest || row.status === "deleted" || row.status === "disabled") {
      throw new AppError("FORBIDDEN", {
        message: `作品图片 ${row.id} 已被删除或停用，请更换图片`,
      });
    }
    if (row.status === "infected" || row.status === "rejected_format") {
      throw new AppError("VALIDATION_ERROR", {
        message: `作品图片 ${row.id} 未通过安全格式或查毒检测，请更换文件`,
      });
    }
    if (params.requireTechnicalPass) {
      const passed =
        (row.status === "pending_review" || row.status === "ready") &&
        row.scannedAt !== null &&
        row.derivedKey !== null &&
        row.derivedDigest !== null &&
        row.scanResult === "clean";
      if (!passed) {
        throw new AppError("VERSION_CONFLICT", {
          message: `作品图片 ${row.id} 尚未通过完整安全检测，请等待检测完成或更换图片`,
          details: { assetId: row.id, status: row.status },
        });
      }
    }
  }

  return { uniqueAssetIds, rows };
}

export function computeWorkRequestDigest(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}
