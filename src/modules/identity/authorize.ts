import { getAppPool } from "@/db/client";
import { AppError, type ErrorCode } from "@/lib/http/errors";
import type { UserRole, UserStatus } from "@/contracts/auth";
import type { DbQueryable } from "./session";

export type ActorRole = "guest" | UserRole;

export const MOD_BASE_PERMISSIONS = ["review", "lock", "report"] as const;
export const MOD_OPTIONAL_PERMISSIONS = ["move", "pin", "feature", "resolve", "mute"] as const;
export const MOD_ALL_PERMISSIONS = [
  ...MOD_BASE_PERMISSIONS,
  ...MOD_OPTIONAL_PERMISSIONS,
] as const;

export type ModeratorPermission = (typeof MOD_ALL_PERMISSIONS)[number];

export type ModeratorScopeState =
  | "invited"
  | "active"
  | "suspended"
  | "expired"
  | "revoked"
  | "declined";

export interface ModeratorScopeGrant {
  categoryId: string;
  state: ModeratorScopeState;
  permissions: readonly string[];
  startsAt: Date;
  endsAt: Date;
}

export interface AuthActor {
  id: string | null;
  role: ActorRole;
  status?: UserStatus;
  mfaEnabled?: boolean;
  recentlyElevated?: boolean;
  /** 等级字段仅作只读兼容携带，绝不参与任何管理或版主权限判断 */
  level?: number;
  /** 实时任期范围快照（由 PG moderator_scopes 查询得出） */
  moderatorScopes?: readonly ModeratorScopeGrant[];
}

export interface AuthResource {
  /** 主题或回复作者 ID；isOp 仅由 resource.authorId === actor.id 实时派生 */
  authorId?: string | null;
  /** 所属分类 ID */
  categoryId?: string | null;
  /** 移区目标分类 ID */
  targetCategoryId?: string | null;
  /** 目标用户 ID（用于禁言/封禁/降级/自我回避校验） */
  targetUserId?: string | null;
  /** 目标用户角色（用于保护在任管理人员与最后一位所有者） */
  targetRole?: UserRole | null;
  /** 拟变更的新角色（用于识别 owner 降级） */
  nextRole?: UserRole | null;
  /** 举报人 ID 列表（利益冲突回避） */
  reporterIds?: readonly string[];
  /** 被举报人 ID（利益冲突回避） */
  reportedUserId?: string | null;
  /** 原裁决者 ID（复议时利益冲突回避） */
  originalDeciderId?: string | null;
  /** 活动主办人/发起人 ID（利益冲突回避） */
  organizerId?: string | null;
  /** 活动参抽人 ID 列表（利益冲突回避） */
  participantIds?: readonly string[];
  /** 是否存在其他已核实的直接利益冲突 */
  hasConflict?: boolean;
  /** 是否为官方活动（仅覆盖 18 的单人站点官方发布例外） */
  isOfficialGiveaway?: boolean;
  /** 活动是否允许楼主参与 */
  allowOp?: boolean;
  /** 主题下是否挂载进行中抽奖活动（禁止随意移区） */
  hasActiveGiveaway?: boolean;
  /** 目标是否为最后一位有效所有者 */
  isLastOwner?: boolean;
  /** 站点当前有效所有者总数（PG 核验自动填充） */
  ownerCount?: number;
  /** 是否为公开可见资源 */
  isPublic?: boolean;
  /** 主题是否处于锁定状态 */
  locked?: boolean;
}

export type AuthAction =
  // 公开阅读
  | "topic:read"
  | "category:read"
  // 普通成员互动
  | "topic:create"
  | "comment:create"
  | "report:create"
  | "giveaway:enter"
  // 楼主（仅本人主题）
  | "topic:edit"
  | "topic:append"
  | "topic:withdraw"
  | "topic:recommend"
  | "topic:accept_answer"
  | "topic:request"
  | "giveaway:host"
  // 版主（仅已授权且任期有效分类）
  | "mod:access"
  | "mod:review"
  | "mod:lock"
  | "mod:report"
  | "mod:move"
  | "mod:pin"
  | "mod:feature"
  | "mod:resolve"
  | "mod:mute"
  // 管理员与所有者
  | "admin:access"
  | "case:decide"
  | "appeal:decide"
  | "giveaway:review"
  | "giveaway:draw_manage"
  | "giveaway:publish_official"
  | "user:manage"
  | "user:role_change"
  | "user:ban"
  | "user:mfa_disable"
  | "moderator:manage"
  | "site:settings"
  | "site:upgrade"
  | "legal:publish"
  | "audit:read"
  | "audit:replay";

export type EffectiveIdentity = "guest" | "user" | "op" | "moderator" | "admin" | "owner";

export interface AuthorizeResult {
  allowed: boolean;
  code?: ErrorCode;
  reason?: string;
  isOp: boolean;
  identity: EffectiveIdentity;
}

const MOD_ACTION_PERMISSION_MAP: Partial<Record<AuthAction, ModeratorPermission>> = {
  "mod:review": "review",
  "mod:lock": "lock",
  "mod:report": "report",
  "mod:move": "move",
  "mod:pin": "pin",
  "mod:feature": "feature",
  "mod:resolve": "resolve",
  "mod:mute": "mute",
};

const CONFLICT_CHECKED_ACTIONS = new Set<AuthAction>([
  "mod:review",
  "mod:lock",
  "mod:report",
  "mod:move",
  "mod:pin",
  "mod:feature",
  "mod:resolve",
  "mod:mute",
  "case:decide",
  "appeal:decide",
  "giveaway:review",
  "giveaway:draw_manage",
]);

const OP_ONLY_ACTIONS = new Set<AuthAction>([
  "topic:edit",
  "topic:append",
  "topic:withdraw",
  "topic:recommend",
  "topic:accept_answer",
  "topic:request",
]);

const ADMIN_OR_OWNER_ACTIONS = new Set<AuthAction>([
  "admin:access",
  "case:decide",
  "appeal:decide",
  "giveaway:review",
  "giveaway:draw_manage",
  "user:manage",
  "user:ban",
  "user:mfa_disable",
  "site:settings",
  "audit:read",
]);

const OWNER_ONLY_ACTIONS = new Set<AuthAction>([
  "moderator:manage",
  "user:role_change",
  "giveaway:publish_official",
  "site:upgrade",
  "audit:replay",
]);

const REAUTH_REQUIRED_ACTIONS = new Set<AuthAction>([
  "moderator:manage",
  "user:role_change",
  "user:ban",
  "user:mfa_disable",
  "giveaway:publish_official",
  "site:upgrade",
  "legal:publish",
]);

function deny(
  code: ErrorCode,
  reason: string,
  isOp: boolean,
  identity: EffectiveIdentity,
): AuthorizeResult {
  return { allowed: false, code, reason, isOp, identity };
}

function allow(isOp: boolean, identity: EffectiveIdentity): AuthorizeResult {
  return { allowed: true, isOp, identity };
}

/**
 * 楼主身份严格由 resource.authorId === actor.id 实时派生，绝不信任客户端传入字段或昵称。
 */
export function deriveIsOp(
  actor: Pick<AuthActor, "id">,
  resource: Pick<AuthResource, "authorId">,
): boolean {
  if (!actor.id || !resource.authorId) return false;
  return actor.id === resource.authorId;
}

/**
 * 检查用户在指定分类与时刻是否持有有效的指定版主权限。
 * 任期区间 [startsAt, endsAt) 到点即失效。
 */
export function isScopeActiveAt(scope: ModeratorScopeGrant, now: Date): boolean {
  return (
    scope.state === "active" &&
    scope.startsAt.getTime() <= now.getTime() &&
    scope.endsAt.getTime() > now.getTime()
  );
}

function evaluateCategoryPermission(
  scopes: readonly ModeratorScopeGrant[],
  categoryId: string,
  permission: ModeratorPermission,
  now: Date,
): "granted" | "expired" | "denied" {
  const matching = scopes.filter((s) => s.categoryId === categoryId);
  if (matching.length === 0) return "denied";

  let sawExpiredOrInactive = false;
  for (const scope of matching) {
    if (!isScopeActiveAt(scope, now)) {
      if (scope.state === "active" || scope.state === "expired" || scope.state === "suspended" || scope.state === "revoked") {
        sawExpiredOrInactive = true;
      }
      continue;
    }
    if (scope.permissions.includes(permission)) {
      return "granted";
    }
  }
  return sawExpiredOrInactive ? "expired" : "denied";
}

function hasAnyActiveScope(scopes: readonly ModeratorScopeGrant[], now: Date): boolean {
  return scopes.some((s) => isScopeActiveAt(s, now));
}

/**
 * 利益冲突回避检查（docs/21-roles.md）：
 * 本人是楼主、相关回复作者、举报人、被举报人、原裁决者、主办人、参抽人或直接目标人时，
 * 即便是 admin/owner 也必须返回 403 RECUSAL_REQUIRED。
 */
export function detectConflictOfInterest(
  actor: Pick<AuthActor, "id">,
  resource: AuthResource,
): string | null {
  if (!actor.id) return null;
  if (resource.hasConflict) return "存在直接利益冲突，须回避并移交";
  if (resource.authorId && resource.authorId === actor.id) {
    return "本人为该内容作者/楼主，须回避并移交其他无冲突人员";
  }
  if (resource.reportedUserId && resource.reportedUserId === actor.id) {
    return "本人为被举报人，须回避并移交";
  }
  if (resource.reporterIds && resource.reporterIds.includes(actor.id)) {
    return "本人为举报人，须回避并移交";
  }
  if (resource.originalDeciderId && resource.originalDeciderId === actor.id) {
    return "本人为原裁决者，复议时须回避并移交其他复核人";
  }
  if (resource.organizerId && resource.organizerId === actor.id) {
    return "本人为活动发起人/主办人，须回避并移交";
  }
  if (resource.participantIds && resource.participantIds.includes(actor.id)) {
    return "本人为活动参抽人，须回避并移交";
  }
  if (resource.targetUserId && resource.targetUserId === actor.id) {
    return "不得以管理身份裁决或处罚本人";
  }
  return null;
}

function isProtectedLastOwnerAction(
  action: AuthAction,
  resource: AuthResource,
): boolean {
  if (resource.targetRole !== "owner") return false;
  const lastOwner =
    resource.isLastOwner === true ||
    (resource.ownerCount !== undefined && resource.ownerCount <= 1);
  if (!lastOwner) return false;

  if (action === "user:ban" || action === "user:mfa_disable") {
    return true;
  }
  if (action === "user:role_change") {
    return resource.nextRole !== undefined && resource.nextRole !== "owner";
  }
  return false;
}

/**
 * 纯逻辑统一授权决策引擎（无数据库 IO）。
 * 注意：actor.level 绝不参与任何管理或版主权限判断。
 */
export function authorizeSync(
  actor: AuthActor,
  action: AuthAction,
  resource: AuthResource = {},
  now: Date = new Date(),
): AuthorizeResult {
  const isOp = deriveIsOp(actor, resource);
  const role: ActorRole = actor.id ? actor.role : "guest";
  const scopes = actor.moderatorScopes ?? [];
  const isAdmin = role === "admin" || role === "owner";
  const isOwner = role === "owner";

  // 1. 公开阅读（封禁用户外，或访客可读公开资源）
  if (action === "topic:read" || action === "category:read") {
    if (resource.isPublic === false) {
      if (role === "guest") return deny("UNAUTHORIZED", "请先登录", isOp, "guest");
      if (isOp) return allow(isOp, "op");
      if (isAdmin && actor.mfaEnabled) return allow(isOp, role);
      if (
        role === "moderator" &&
        actor.mfaEnabled &&
        resource.categoryId &&
        evaluateCategoryPermission(scopes, resource.categoryId, "review", now) === "granted"
      ) {
        return allow(isOp, "moderator");
      }
      return deny("NOT_FOUND", "请求的资源不存在或不可见", isOp, role);
    }
    return allow(isOp, isOp ? "op" : role);
  }

  // 2. 必须登录
  if (role === "guest" || !actor.id) {
    return deny("UNAUTHORIZED", "请先登录", false, "guest");
  }

  // 3. 账号状态限制（封禁/注销/受限）
  if (actor.status === "erased" || actor.status === "closing") {
    return deny("UNAUTHORIZED", "账号已停用或正在注销", isOp, role);
  }
  if (actor.status === "banned") {
    return deny("ACCOUNT_RESTRICTED", "当前账号已被封禁，无权执行此操作", isOp, role);
  }

  // 4. 保护最后一位所有者（禁止降级、封禁或停用二步）
  if (isProtectedLastOwnerAction(action, resource)) {
    return deny(
      "FORBIDDEN",
      "最后一位所有者不得降级、封禁或停用二步验证",
      isOp,
      role,
    );
  }

  // 5. 普通用户动作（楼主仍按普通用户规则参加活动、举报、发帖）
  if (action === "report:create") {
    return allow(isOp, isOp ? "op" : role);
  }
  if (action === "topic:create" || action === "comment:create" || action === "giveaway:host") {
    if (actor.status === "restricted") {
      return deny("ACCOUNT_RESTRICTED", "当前账号处于受限状态，无法执行此操作", isOp, role);
    }
    if (action === "comment:create" && resource.locked) {
      return deny("FORBIDDEN", "主题已锁定，无法回复", isOp, role);
    }
    return allow(isOp, isOp ? "op" : role);
  }
  if (action === "giveaway:enter") {
    if (actor.status === "restricted") {
      return deny("ACCOUNT_RESTRICTED", "当前账号处于受限状态，无法报名活动", isOp, role);
    }
    if (resource.organizerId && resource.organizerId === actor.id) {
      return deny("ENTRY_INELIGIBLE", "活动发起人不得参加本人发起的活动", isOp, role);
    }
    if (isOp && !resource.allowOp) {
      return deny("OP_NOT_ALLOWED", "当前活动不允许楼主本人参与", true, "op");
    }
    return allow(isOp, isOp ? "op" : role);
  }

  // 6. 楼主专属动作（严格依赖实时派生的 isOp）
  if (OP_ONLY_ACTIONS.has(action)) {
    if (actor.status === "restricted") {
      return deny("ACCOUNT_RESTRICTED", "当前账号处于受限状态", isOp, role);
    }
    if (!isOp) {
      return deny("FORBIDDEN", "仅本主题楼主可执行此操作", false, role);
    }
    return allow(true, "op");
  }

  // 7. 后台/版主管理动作：强制已启用 MFA（不看用户 level）
  const modPermission = MOD_ACTION_PERMISSION_MAP[action];
  const isModSurface = action === "mod:access" || modPermission !== undefined;
  const isAdminSurface = ADMIN_OR_OWNER_ACTIONS.has(action) || OWNER_ONLY_ACTIONS.has(action) || action === "legal:publish";

  if (isModSurface || isAdminSurface) {
    // 非管理角色即便持有高成长等级，也不得获得任何管理权限。
    if (!isModSurface && !isAdmin) {
      return deny("FORBIDDEN", "无权执行管理操作", isOp, role);
    }
    if (isModSurface && !isAdmin && role !== "moderator" && scopes.length === 0) {
      return deny("SCOPE_DENIED", "无该分类或范围的版主权限", isOp, role);
    }

    if (!actor.mfaEnabled) {
      return deny("MFA_REQUIRED", "后台与版主操作必须先启用二步验证", isOp, role);
    }
  }

  // 8. 利益冲突强制回避（即便是 admin/owner 也不可绕过，返回 403 RECUSAL_REQUIRED）
  if (CONFLICT_CHECKED_ACTIONS.has(action)) {
    const conflictReason = detectConflictOfInterest(actor, resource);
    if (conflictReason) {
      return deny("RECUSAL_REQUIRED", conflictReason, isOp, isAdmin ? role : "moderator");
    }
  }

  // 9. 敏感操作要求近期认证（5 分钟内）
  if (REAUTH_REQUIRED_ACTIONS.has(action)) {
    if (isOwner || (action === "legal:publish" && isAdmin) || (isAdmin && action !== "moderator:manage" && action !== "user:role_change" && action !== "giveaway:publish_official" && action !== "site:upgrade")) {
      if (!actor.recentlyElevated) {
        return deny("REAUTH_REQUIRED", "该敏感操作需要 5 分钟内完成二次认证", isOp, role);
      }
    }
  }

  // 10. 版主工作台入口（传入 categoryId 时严格限定本区生效任期，防止跨版主越权读取/移交）
  if (action === "mod:access") {
    if (isAdmin) return allow(isOp, role);
    if (resource.categoryId) {
      const catScopes = scopes.filter((s) => s.categoryId === resource.categoryId);
      if (catScopes.some((s) => isScopeActiveAt(s, now))) {
        return allow(isOp, "moderator");
      }
      if (catScopes.length > 0) {
        return deny("SCOPE_EXPIRED", "当前分类版主任期已到期、暂停或撤销", isOp, role);
      }
      return deny("SCOPE_DENIED", "无该分类的版主权限", isOp, role);
    }
    if (hasAnyActiveScope(scopes, now)) return allow(isOp, "moderator");
    return deny(
      scopes.length > 0 ? "SCOPE_EXPIRED" : "SCOPE_DENIED",
      scopes.length > 0 ? "版主任期已到期、暂停或撤销" : "当前无有效版主辖区",
      isOp,
      role,
    );
  }

  // 11. 分区版主动作
  if (modPermission) {
    // 不可处罚其他在任管理人员（管理员也不应通过版主通道绕过）
    if (
      action === "mod:mute" &&
      resource.targetRole &&
      (resource.targetRole === "moderator" || resource.targetRole === "admin" || resource.targetRole === "owner")
    ) {
      return deny("FORBIDDEN", "不得以分区版主身份处罚其他在任管理人员，请上报管理员", isOp, isAdmin ? role : "moderator");
    }

    // 活动进行中禁止随意移区（docs/21-roles.md）
    if (action === "mod:move" && resource.hasActiveGiveaway) {
      return deny("TOPIC_ACTIVITY_CONFLICT", "主题挂载进行中活动，须先处理活动后再移区", isOp, isAdmin ? role : "moderator");
    }

    if (isAdmin) {
      return allow(isOp, role);
    }

    if (!resource.categoryId) {
      return deny("SCOPE_DENIED", "缺少目标分类标识，无法校验版主权限", isOp, role);
    }

    const sourceStatus = evaluateCategoryPermission(scopes, resource.categoryId, modPermission, now);
    if (sourceStatus === "expired") {
      return deny("SCOPE_EXPIRED", "当前分类版主任期已到期、暂停或撤销", isOp, role);
    }
    if (sourceStatus !== "granted") {
      return deny("SCOPE_DENIED", "无该分类的对应版主权限", isOp, role);
    }

    // 跨区移区必须同时具备源区与目标区的生效 move 权限
    if (action === "mod:move") {
      if (!resource.targetCategoryId) {
        return deny("VALIDATION_ERROR", "移区操作必须指定目标分类", isOp, "moderator");
      }
      const targetStatus = evaluateCategoryPermission(scopes, resource.targetCategoryId, "move", now);
      if (targetStatus === "expired") {
        return deny("SCOPE_EXPIRED", "目标分类版主任期已到期、暂停或撤销", isOp, role);
      }
      if (targetStatus !== "granted") {
        return deny("SCOPE_DENIED", "跨区移动必须同时拥有源分类与目标分类的 move 权限", isOp, role);
      }
    }

    return allow(isOp, "moderator");
  }

  // 12. 仅所有者动作
  if (OWNER_ONLY_ACTIONS.has(action)) {
    if (!isOwner) {
      return deny("FORBIDDEN", "仅站点所有者可执行此操作", isOp, role);
    }
    if (action === "giveaway:publish_official") {
      if (!resource.isOfficialGiveaway) {
        return deny("FORBIDDEN", "单人站点发布例外仅适用于官方活动，不可自审会员活动", isOp, "owner");
      }
    }
    return allow(isOp, "owner");
  }

  // 13. 法律文档发布（所有者或授权管理员，且须近期认证）
  if (action === "legal:publish") {
    if (!isAdmin) {
      return deny("FORBIDDEN", "仅所有者或管理员可发布法律文档", isOp, role);
    }
    return allow(isOp, role);
  }

  // 14. 管理员及所有者动作
  if (ADMIN_OR_OWNER_ACTIONS.has(action)) {
    if (!isAdmin) {
      return deny("FORBIDDEN", "仅管理员或所有者可执行此操作", isOp, role);
    }
    // 禁止管理员绕过任命或变更其他管理员/所有者角色
    if (action === "user:ban" && resource.targetRole === "owner" && !isOwner) {
      return deny("FORBIDDEN", "管理员无权封禁站点所有者", isOp, role);
    }
    if (action === "user:mfa_disable" && resource.targetRole === "owner" && !isOwner) {
      return deny("FORBIDDEN", "管理员无权停用所有者二步验证", isOp, role);
    }
    return allow(isOp, role);
  }

  return deny("FORBIDDEN", "未授权的操作", isOp, role);
}

export interface AuthorizeOptions {
  now?: Date;
  client?: DbQueryable;
}

/**
 * 统一权限引擎（PG 实时核验版）：
 * - 实时从 PG 查询 users（role/status）、mfa_factors（enabled_at）、moderator_scopes（生效任期）
 * - 在涉及保护最后一位所有者时实时统计有效 owner 数量
 * - 供所有 Route Handler、Server Action、RSC 共用
 */
export async function authorize(
  actor: AuthActor,
  action: AuthAction,
  resource: AuthResource = {},
  options: AuthorizeOptions = {},
): Promise<AuthorizeResult> {
  const now = options.now ?? new Date();
  if (!actor.id) {
    return authorizeSync(actor, action, resource, now);
  }

  const db = options.client ?? getAppPool();

  // 实时读取用户最新角色、状态与 MFA 启用状态（不信任缓存或客户端值）
  const userRes = await db.query<{
    role: UserRole;
    status: UserStatus;
    mfa_enabled: boolean;
  }>(
    `SELECT
       u."role",
       u."status",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "users" u
     WHERE u."id" = $1`,
    [actor.id],
  );
  const userRow = userRes.rows[0];
  if (!userRow) {
    return authorizeSync({ id: null, role: "guest" }, action, resource, now);
  }

  // 实时查询版主分区授权（包括已过期/撤销记录，以便准确区分 SCOPE_EXPIRED 与 SCOPE_DENIED）
  const scopeRes = await db.query<{
    category_id: string;
    state: ModeratorScopeState;
    permissions: unknown;
    starts_at: Date;
    ends_at: Date;
  }>(
    `SELECT "category_id"::text, "state", "permissions", "starts_at", "ends_at"
     FROM "moderator_scopes"
     WHERE "user_id" = $1`,
    [actor.id],
  );

  const liveScopes: ModeratorScopeGrant[] = scopeRes.rows.map((r) => ({
    categoryId: r.category_id,
    state: r.state,
    permissions: Array.isArray(r.permissions)
      ? r.permissions.filter((p): p is string => typeof p === "string")
      : [],
    startsAt: r.starts_at,
    endsAt: r.ends_at,
  }));

  let hydratedResource: AuthResource = resource;

  // 若涉及目标用户，且调用方未提供 targetRole，实时查 PG 防绕过
  if (
    resource.targetUserId &&
    (action === "mod:mute" ||
      action === "user:ban" ||
      action === "user:role_change" ||
      action === "user:mfa_disable")
  ) {
    const targetRes = await db.query<{ role: UserRole }>(
      `SELECT "role" FROM "users" WHERE "id" = $1`,
      [resource.targetUserId],
    );
    const targetRole = targetRes.rows[0]?.role ?? resource.targetRole;
    hydratedResource = { ...hydratedResource, targetRole };
  }

  // 若目标为 owner 且为降级/封禁/停用二步，实时统计当前有效 owner 数量
  if (
    hydratedResource.targetRole === "owner" &&
    (action === "user:ban" || action === "user:role_change" || action === "user:mfa_disable")
  ) {
    const ownerRes = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM "users"
       WHERE "role" = 'owner'
         AND "status" NOT IN ('banned', 'closing', 'erased')`,
    );
    const ownerCount = Number(ownerRes.rows[0]?.count ?? 0);
    hydratedResource = { ...hydratedResource, ownerCount };
  }

  const hydratedActor: AuthActor = {
    id: actor.id,
    role: userRow.role,
    status: userRow.status,
    mfaEnabled: Boolean(userRow.mfa_enabled),
    recentlyElevated: Boolean(actor.recentlyElevated),
    // 不传/不使用 level 做任何权限判定
    moderatorScopes: liveScopes,
  };

  return authorizeSync(hydratedActor, action, hydratedResource, now);
}

/**
 * 强校验版：未授权直接抛出对应的 AppError（含 403 RECUSAL_REQUIRED / SCOPE_DENIED / 409 SCOPE_EXPIRED 等）。
 */
export async function assertAuthorized(
  actor: AuthActor,
  action: AuthAction,
  resource: AuthResource = {},
  options: AuthorizeOptions = {},
): Promise<AuthorizeResult> {
  const decision = await authorize(actor, action, resource, options);
  if (!decision.allowed) {
    throw new AppError(decision.code ?? "FORBIDDEN", {
      message: decision.reason,
    });
  }
  return decision;
}

/**
 * 仅在纯逻辑场景使用的强校验版本。
 */
export function assertAuthorizedSync(
  actor: AuthActor,
  action: AuthAction,
  resource: AuthResource = {},
  now: Date = new Date(),
): AuthorizeResult {
  const decision = authorizeSync(actor, action, resource, now);
  if (!decision.allowed) {
    throw new AppError(decision.code ?? "FORBIDDEN", {
      message: decision.reason,
    });
  }
  return decision;
}
