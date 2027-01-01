import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import {
  MOD_ALL_PERMISSIONS,
  authorize,
  type AuthActor,
  type ModeratorPermission,
} from "@/modules/identity/authorize";

export type WorkbenchTab = "pending" | "reports" | "requests" | "transfers" | "mine";

export interface WorkbenchScopeSummary {
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  permissions: ModeratorPermission[];
  startsAt: string;
  endsAt: string;
}

export interface WorkbenchItem {
  id: string;
  itemType: "case" | "topic_request" | "audit";
  kind?: string;
  kindLabel?: string;
  title: string;
  targetTitle?: string | null;
  excerpt?: string | null;
  subtitle: string;
  nextActionHint?: string;
  categoryId: string | null;
  categoryName: string | null;
  status: string;
  statusLabel: string;
  priority?: number;
  link: string;
  topicId?: string | null;
  workId?: string | null;
  workVersionLabel?: string | null;
  needsRecusal?: boolean;
  createdAt: string;
}

export const CASE_KIND_LABELS: Record<string, string> = {
  risk_topic: "主题待审核",
  risk_comment: "评论待审核",
  turnstile_topic: "人机复核主题",
  turnstile_comment: "人机复核评论",
  report_topic: "主题举报",
  report_comment: "评论举报",
  report_user: "用户举报",
  report_giveaway: "抽奖举报",
  report_work_version: "作品版本风险",
  invite_review: "候补邀请审核",
  topic_request: "楼主管理申请",
};

export const CASE_STATUS_LABELS: Record<string, string> = {
  open: "待处理",
  claimed: "处理中",
  resolved: "已结案",
  dismissed: "已驳回",
  appealed: "申诉复核中",
  submitted: "待审批",
  accepted: "已通过",
  rejected: "已拒绝",
  ok: "成功",
  denied: "已拒绝",
  error: "异常",
};

export const TOPIC_REQUEST_KIND_LABELS: Record<string, string> = {
  lock: "锁定主题",
  unlock: "解锁主题",
  remove: "移除主题",
  move: "移动分区",
  pin: "置顶申请",
  feature: "精华申请",
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "case.claim": "领取审核案件",
  "case.confirm": "确认违规处置",
  "case.dismiss": "驳回审核案件",
  "case.transfer": "移交案件回避",
  "case.warn": "发出社区警告",
  "case.mute": "执行分区禁言",
  "case.unmute": "解除分区禁言",
  "topic_request.accepted": "通过楼主申请",
  "topic_request.rejected": "驳回楼主申请",
  "moderator.invite": "邀请版主任命",
  "moderator.accept": "接受版主任命",
  "moderator.revoke": "撤销版主权限",
  "settings.publish": "发布站点设置",
  "settings.draft": "保存设置草稿",
  "settings.revert": "回退站点设置",
  "giveaway.entry.withdraw": "退出抽奖报名",
  "giveaway.submit": "提交抽奖审核",
  "giveaway.topic_permission.respond": "回应楼主关联授权",
};

export function getCaseKindLabel(kind: string): string {
  return CASE_KIND_LABELS[kind] ?? "治理事项";
}

export function getCaseStatusLabel(status: string): string {
  return CASE_STATUS_LABELS[status] ?? status;
}

export function getTopicRequestKindLabel(kind: string): string {
  return TOPIC_REQUEST_KIND_LABELS[kind] ?? "管理申请";
}

function getNextActionHint(tab: WorkbenchTab, status: string, kind: string): string {
  if (tab === "mine") return "历史操作留痕";
  if (tab === "requests") return "核查原帖后通过或驳回";
  if (tab === "transfers") return "需无冲突人员接手处置";
  if (status === "claimed") return "已领取，请完成裁决";
  if (status === "appealed") return "需复核人员独立重审";
  if (kind.startsWith("report_")) return "核对举报依据并裁决";
  if (kind === "invite_review") return "核查候补资料并审批";
  return "待认领并审核内容";
}

function sanitizeExcerpt(raw: string | null | undefined, maxLen = 100): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " [代码片段] ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function parsePerms(raw: unknown): ModeratorPermission[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(MOD_ALL_PERMISSIONS);
  return [...new Set(raw.filter((p): p is ModeratorPermission => typeof p === "string" && allowed.has(p)))];
}

/**
 * 版主独立工作台（/mod，docs/21）：
 * - 顶部返回有效辖区、权限与任期
 * - 五个 tab：pending（待审）、reports（举报）、requests（楼主申请）、transfers（待移交/回避）、mine（我的操作）
 * - admin/owner 可见全站，版主严格限于实时有效任期分类；列表只透出辖区内可见主题标题与脱敏纯文本摘要
 */
export async function getModeratorWorkbench(params: {
  actor: AuthActor;
  categoryId?: string;
  tab?: WorkbenchTab;
  page?: number;
  pageSize?: number;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const db = getAppPool();
  const access = await authorize(params.actor, "mod:access", {}, { now, client: db });
  if (!access.allowed) {
    throw new AppError(access.code ?? "SCOPE_DENIED", { message: access.reason });
  }

  const isGlobalAdmin = access.identity === "admin" || access.identity === "owner";

  // 1. 查询当前用户有效辖区
  const scopeRows = isGlobalAdmin
    ? await db.query<{
        category_id: string;
        category_slug: string;
        category_name: string;
        permissions: unknown;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT "id"::text AS category_id, "slug" AS category_slug, "name" AS category_name,
                '["review","lock","report","move","pin","feature","resolve","mute"]'::jsonb AS permissions,
                now() AS starts_at, (now() + interval '365 days') AS ends_at
         FROM "categories" WHERE "status" = 'active' ORDER BY "position" ASC, "id" ASC`,
      )
    : await db.query<{
        category_id: string;
        category_slug: string;
        category_name: string;
        permissions: unknown;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT
           ms."category_id"::text,
           c."slug" AS category_slug,
           c."name" AS category_name,
           ms."permissions",
           ms."starts_at",
           ms."ends_at"
         FROM "moderator_scopes" ms
         INNER JOIN "categories" c ON c."id" = ms."category_id"
         WHERE ms."user_id" = $1
           AND ms."state" = 'active'
           AND ms."starts_at" <= $2
           AND ms."ends_at" > $2
         ORDER BY c."position" ASC, ms."id" ASC`,
        [params.actor.id!, now],
      );

  const scopes: WorkbenchScopeSummary[] = scopeRows.rows.map((r) => ({
    categoryId: r.category_id,
    categorySlug: r.category_slug,
    categoryName: r.category_name,
    permissions: parsePerms(r.permissions),
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
  }));

  const allowedCatIds = scopes.map((s) => s.categoryId);
  const effectiveCatIds =
    params.categoryId && allowedCatIds.includes(params.categoryId)
      ? [params.categoryId]
      : allowedCatIds;

  const tab: WorkbenchTab = params.tab ?? "pending";
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  // 2. 统计各 Tab 数量
  const [pendingCnt, reportsCnt, requestsCnt, transfersCnt, mineCnt] = await Promise.all([
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "cases"
       WHERE "status" IN ('open', 'claimed')
         AND "kind" IN ('risk_topic', 'risk_comment', 'turnstile_topic', 'turnstile_comment')
         AND ($1::boolean OR "category_id" = ANY($2::bigint[]))`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds],
    ),
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "cases"
       WHERE "status" IN ('open', 'claimed')
         AND "kind" IN ('report_topic', 'report_comment', 'report_user', 'report_giveaway', 'report_work_version', 'invite_review')
         AND ($1::boolean OR "category_id" = ANY($2::bigint[]))`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds],
    ),
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "topic_requests" r
       INNER JOIN "topics" t ON t."id" = r."topic_id"
       WHERE r."status" = 'submitted'
         AND ($1::boolean OR t."category_id" = ANY($2::bigint[]))`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds],
    ),
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "cases" c
       WHERE c."status" IN ('open', 'claimed', 'appealed')
         AND ($1::boolean OR c."category_id" = ANY($2::bigint[]))
         AND EXISTS (
           SELECT 1 FROM "audit" a
           WHERE a."target" = 'case:' || c."id"::text AND a."action" = 'case.transfer'
         )`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds],
    ),
    db.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "audit" WHERE "actor_id" = $1`,
      [params.actor.id!],
    ),
  ]);

  const counts = {
    pending: Number(pendingCnt.rows[0]?.cnt ?? 0),
    reports: Number(reportsCnt.rows[0]?.cnt ?? 0),
    requests: Number(requestsCnt.rows[0]?.cnt ?? 0),
    transfers: Number(transfersCnt.rows[0]?.cnt ?? 0),
    mine: Number(mineCnt.rows[0]?.cnt ?? 0),
  };

  let items: WorkbenchItem[] = [];
  const total = counts[tab];

  if (tab === "pending" || tab === "reports" || tab === "transfers") {
    const kindFilter =
      tab === "pending"
        ? `AND c."kind" IN ('risk_topic', 'risk_comment', 'turnstile_topic', 'turnstile_comment')`
        : tab === "reports"
          ? `AND c."kind" IN ('report_topic', 'report_comment', 'report_user', 'report_giveaway', 'report_work_version', 'invite_review')`
          : `AND EXISTS (SELECT 1 FROM "audit" a WHERE a."target" = 'case:' || c."id"::text AND a."action" = 'case.transfer')`;

    const res = await db.query<{
      id: string;
      kind: string;
      resource_id: string;
      category_id: string | null;
      category_name: string | null;
      status: string;
      priority: number;
      reason: string | null;
      created_at: Date;
      topic_title: string | null;
      topic_excerpt: string | null;
      comment_excerpt: string | null;
      comment_topic_title: string | null;
      work_id: string | null;
      work_version_label: string | null;
      work_version_tagline: string | null;
      work_topic_id: string | null;
      work_topic_title: string | null;
    }>(
      `SELECT
         c."id"::text,
         c."kind",
         c."resource_id"::text,
         c."category_id"::text,
         cat."name" AS category_name,
         c."status",
         c."priority",
         c."reason",
         c."created_at",
         t."title" AS topic_title,
         CASE WHEN t."status" IN ('published', 'pending_review', 'folded', 'locked') THEN left(t."body_md", 220) ELSE NULL END AS topic_excerpt,
         CASE WHEN cm."status" IN ('published', 'pending_review', 'folded') THEN left(cm."body_md", 220) ELSE NULL END AS comment_excerpt,
         ct."title" AS comment_topic_title,
         w."id"::text AS work_id,
         wv."label" AS work_version_label,
         wv."tagline" AS work_version_tagline,
         wt."id"::text AS work_topic_id,
         wt."title" AS work_topic_title
       FROM "cases" c
       LEFT JOIN "categories" cat ON cat."id" = c."category_id"
       LEFT JOIN "topics" t
         ON c."kind" IN ('risk_topic', 'turnstile_topic', 'report_topic')
        AND t."id" = c."resource_id"
        AND ($1::boolean OR t."category_id" = ANY($2::bigint[]))
       LEFT JOIN "comments" cm
         ON c."kind" IN ('risk_comment', 'turnstile_comment', 'report_comment')
        AND cm."id" = c."resource_id"
       LEFT JOIN "topics" ct
         ON ct."id" = cm."topic_id"
        AND ($1::boolean OR ct."category_id" = ANY($2::bigint[]))
       LEFT JOIN "work_versions" wv
         ON c."kind" = 'report_work_version'
        AND wv."id" = c."resource_id"
       LEFT JOIN "works" w
         ON w."id" = wv."work_id"
       LEFT JOIN "topics" wt
         ON wt."id" = w."topic_id"
        AND ($1::boolean OR wt."category_id" = ANY($2::bigint[]))
       WHERE c."status" IN ('open', 'claimed', 'appealed')
         AND ($1::boolean OR c."category_id" = ANY($2::bigint[]))
         ${kindFilter}
       ORDER BY c."priority" DESC, c."created_at" ASC, c."id" ASC
       LIMIT $3 OFFSET $4`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds, pageSize, offset],
    );

    items = res.rows.map((r) => {
      const kindLabel = getCaseKindLabel(r.kind);
      const statusLabel = getCaseStatusLabel(r.status);
      const isCommentKind =
        r.kind === "risk_comment" ||
        r.kind === "turnstile_comment" ||
        r.kind === "report_comment";
      const isWorkVersionKind = r.kind === "report_work_version";
      const targetTitle = isCommentKind
        ? r.comment_topic_title
        : isWorkVersionKind
          ? r.work_topic_title
          : r.topic_title;
      // 对评论类案件，仅当所属主题在当前辖区可见时才透出纯文本摘要，避免越权泄漏
      const rawBody = isCommentKind
        ? r.comment_topic_title
          ? r.comment_excerpt
          : null
        : isWorkVersionKind
          ? r.work_topic_title
            ? r.work_version_tagline
            : null
          : r.topic_excerpt;
      const excerpt = sanitizeExcerpt(rawBody, 100);
      const displayTitle = isWorkVersionKind && targetTitle
        ? `${targetTitle}${r.work_version_label ? `（${r.work_version_label}）` : ""}`
        : targetTitle
          ? `${targetTitle}`
          : `${kindLabel}（案件 #${r.id}）`;
      const subtitle =
        excerpt ??
        (r.reason ? sanitizeExcerpt(r.reason, 100) : null) ??
        "打开右侧案件详情查看上下文并处置";

      return {
        id: r.id,
        itemType: "case",
        kind: r.kind,
        kindLabel,
        title: displayTitle,
        targetTitle,
        excerpt,
        subtitle,
        nextActionHint: getNextActionHint(tab, r.status, r.kind),
        categoryId: r.category_id,
        categoryName: r.category_name,
        status: r.status,
        statusLabel,
        priority: r.priority,
        link: `/mod?tab=${tab}&case=${r.id}`,
        ...(r.work_topic_id ? { topicId: r.work_topic_id } : {}),
        ...(r.work_id ? { workId: r.work_id } : {}),
        ...(r.work_version_label ? { workVersionLabel: r.work_version_label } : {}),
        createdAt: r.created_at.toISOString(),
      };
    });
  } else if (tab === "requests") {
    const res = await db.query<{
      id: string;
      topic_id: string;
      topic_title: string;
      category_id: string;
      category_name: string;
      kind: string;
      reason: string;
      status: string;
      created_at: Date;
    }>(
      `SELECT
         r."id"::text,
         r."topic_id"::text,
         t."title" AS topic_title,
         t."category_id"::text,
         cat."name" AS category_name,
         r."kind",
         r."reason",
         r."status",
         r."created_at"
       FROM "topic_requests" r
       INNER JOIN "topics" t ON t."id" = r."topic_id"
       INNER JOIN "categories" cat ON cat."id" = t."category_id"
       WHERE r."status" = 'submitted'
         AND ($1::boolean OR t."category_id" = ANY($2::bigint[]))
       ORDER BY r."created_at" ASC, r."id" ASC
       LIMIT $3 OFFSET $4`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds, pageSize, offset],
    );
    items = res.rows.map((r) => {
      const reqLabel = getTopicRequestKindLabel(r.kind);
      return {
        id: r.id,
        itemType: "topic_request",
        kind: r.kind,
        kindLabel: reqLabel,
        title: r.topic_title,
        targetTitle: r.topic_title,
        excerpt: sanitizeExcerpt(r.reason, 100),
        subtitle: sanitizeExcerpt(r.reason, 120) ?? "楼主发起管理申请",
        nextActionHint: getNextActionHint("requests", r.status, r.kind),
        categoryId: r.category_id,
        categoryName: r.category_name,
        status: r.status,
        statusLabel: getCaseStatusLabel(r.status),
        link: `/t/${r.topic_id}`,
        createdAt: r.created_at.toISOString(),
      };
    });
  } else {
    const res = await db.query<{
      id: string;
      action: string;
      target: string;
      reason: string | null;
      result: string;
      created_at: Date;
    }>(
      `SELECT "id"::text, "action", "target", "reason", "result", "created_at"
       FROM "audit"
       WHERE "actor_id" = $1
       ORDER BY "id" DESC
       LIMIT $2 OFFSET $3`,
      [params.actor.id!, pageSize, offset],
    );
    items = res.rows.map((r) => ({
      id: r.id,
      itemType: "audit",
      kind: r.action,
      kindLabel: AUDIT_ACTION_LABELS[r.action] ?? "治理操作",
      title: AUDIT_ACTION_LABELS[r.action] ?? "治理操作",
      subtitle: r.reason ? sanitizeExcerpt(r.reason, 100) ?? "已记录审计" : "已记录审计",
      nextActionHint: getNextActionHint("mine", r.result, r.action),
      categoryId: null,
      categoryName: null,
      status: r.result,
      statusLabel: getCaseStatusLabel(r.result),
      link: "/mod?tab=mine",
      createdAt: r.created_at.toISOString(),
    }));
  }

  return {
    identity: access.identity,
    scopes,
    tab,
    counts,
    items,
    page,
    pageSize,
    hasMore: offset + items.length < total,
    total,
  };
}
