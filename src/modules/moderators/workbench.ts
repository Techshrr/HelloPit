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
  title: string;
  subtitle: string;
  categoryId: string | null;
  categoryName: string | null;
  status: string;
  priority?: number;
  link: string;
  needsRecusal?: boolean;
  createdAt: string;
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
 * - admin/owner 可见全站，版主严格限于实时有效任期分类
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
         AND "kind" IN ('report_topic', 'report_comment', 'report_user', 'report_giveaway', 'invite_review')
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
          ? `AND c."kind" IN ('report_topic', 'report_comment', 'report_user', 'report_giveaway', 'invite_review')`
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
         c."created_at"
       FROM "cases" c
       LEFT JOIN "categories" cat ON cat."id" = c."category_id"
       WHERE c."status" IN ('open', 'claimed', 'appealed')
         AND ($1::boolean OR c."category_id" = ANY($2::bigint[]))
         ${kindFilter}
       ORDER BY c."priority" DESC, c."created_at" ASC, c."id" ASC
       LIMIT $3 OFFSET $4`,
      [isGlobalAdmin && !params.categoryId, effectiveCatIds, pageSize, offset],
    );

    items = res.rows.map((r) => ({
      id: r.id,
      itemType: "case",
      title: `案件 #${r.id} · ${r.kind}`,
      subtitle: r.reason ? r.reason.slice(0, 120) : `目标 #${r.resource_id}`,
      categoryId: r.category_id,
      categoryName: r.category_name,
      status: r.status,
      priority: r.priority,
      link: `/mod?tab=${tab}&case=${r.id}`,
      createdAt: r.created_at.toISOString(),
    }));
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
    items = res.rows.map((r) => ({
      id: r.id,
      itemType: "topic_request",
      title: `申请${r.kind} · ${r.topic_title}`,
      subtitle: r.reason.slice(0, 120),
      categoryId: r.category_id,
      categoryName: r.category_name,
      status: r.status,
      link: `/t/${r.topic_id}`,
      createdAt: r.created_at.toISOString(),
    }));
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
      title: r.action,
      subtitle: r.reason ? `${r.target} · ${r.reason.slice(0, 100)}` : r.target,
      categoryId: null,
      categoryName: null,
      status: r.result,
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
