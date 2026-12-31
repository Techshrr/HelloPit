import type { PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import {
  assertAuthorized,
  authorize,
  deriveIsOp,
  isScopeActiveAt,
  type AuthActor,
  type ModeratorScopeGrant,
  type ModeratorScopeState,
} from "@/modules/identity/authorize";
import type { DbQueryable } from "@/modules/identity/session";
import { getEffectiveRuntimeSection } from "@/modules/community/runtime-settings";
import {
  RENDER_VERSION,
  applyOutboundJumpMap,
  createOutboundLinks,
  ensureHtmlAnchorScope,
  renderMarkdown,
} from "@/modules/community/render";
import type {
  ActionsDto,
  TopicAction,
} from "@/contracts/roles";
import type { z } from "zod";
import type { PublicModeratorRowSchema, TopicRequestKindSchema } from "@/contracts/roles";

export type PublicModeratorRow = z.infer<typeof PublicModeratorRowSchema>;
export type TopicRequestKind = z.infer<typeof TopicRequestKindSchema>;

export const MAX_TOPIC_UPDATES_PER_DAY = 3;
export const TOPIC_UPDATE_MAX_CHARS = 1000;
const ACTIVE_GIVEAWAY_STATES = ["submitted", "scheduled", "open", "paused", "frozen"] as const;

export interface TopicUpdateItem {
  id: string;
  topicId: string;
  authorId: string;
  version: number;
  bodyMd: string;
  bodyHtml: string;
  status: string;
  publishedAt: string | null;
  createdAt: string;
}

export interface TopicRequestItem {
  id: string;
  topicId: string;
  topicTitle: string;
  authorId: string;
  kind: TopicRequestKind;
  targetCategoryId: string | null;
  targetCategoryName: string | null;
  status: "submitted" | "accepted" | "rejected" | "withdrawn";
  reason: string;
  decisionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

function getSiteTimezone(): string {
  return process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai";
}

/**
 * 计算指定 UTC 时间戳在站点当地自然日的起止边界（用于每日 3 条追加说明限额）。
 */
export function getLocalDayBoundsUtc(now: Date, timeZone = getSiteTimezone()): {
  dayKey: string;
  startUtc: Date;
  endUtc: Date;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dayKey = formatter.format(now); // YYYY-MM-DD
  // 通过 Intl 计算该时区相对 UTC 的毫秒偏移
  const tzParts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);

  const partMap: Record<string, number> = {};
  for (const part of tzParts) {
    if (part.type !== "literal") {
      partMap[part.type] = Number.parseInt(part.value, 10);
    }
  }
  const hour = partMap.hour === 24 ? 0 : (partMap.hour ?? 0);
  const localAsUtcMs = Date.UTC(
    partMap.year ?? now.getUTCFullYear(),
    (partMap.month ?? now.getUTCMonth() + 1) - 1,
    partMap.day ?? now.getUTCDate(),
    hour,
    partMap.minute ?? 0,
    partMap.second ?? 0,
  );
  // 去掉毫秒以对齐整秒偏移
  const offsetMs = localAsUtcMs - Math.floor(now.getTime() / 1000) * 1000;

  const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10));
  const startUtcMs = Date.UTC(y!, m! - 1, d!, 0, 0, 0) - offsetMs;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;
  return {
    dayKey,
    startUtc: new Date(startUtcMs),
    endUtc: new Date(endUtcMs),
  };
}

function parsePermissionsArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

/**
 * 实时查询用户在指定分类是否为有效任期内的版主（docs/21：跨区不显版主签，到点即失效）。
 */
export async function getUserActiveScopeInCategory(
  client: DbQueryable,
  userId: string,
  categoryId: string,
  now: Date,
): Promise<ModeratorScopeGrant | null> {
  const res = await client.query<{
    category_id: string;
    state: ModeratorScopeState;
    permissions: unknown;
    starts_at: Date;
    ends_at: Date;
  }>(
    `SELECT "category_id"::text, "state", "permissions", "starts_at", "ends_at"
     FROM "moderator_scopes"
     WHERE "user_id" = $1
       AND "category_id" = $2
       AND "state" = 'active'
       AND "starts_at" <= $3
       AND "ends_at" > $3
     LIMIT 1`,
    [userId, categoryId, now],
  );
  const row = res.rows[0];
  if (!row) return null;
  const scope: ModeratorScopeGrant = {
    categoryId: row.category_id,
    state: row.state,
    permissions: parsePermissionsArray(row.permissions),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
  };
  return isScopeActiveAt(scope, now) ? scope : null;
}

/**
 * 公开查询本区有效任期内的版主名录（docs/21：不含离任原因、邮箱或内部权限明细）。
 */
export async function listCategoryModerators(
  categoryId: string,
  now: Date = new Date(),
  client?: DbQueryable,
): Promise<{ categorySlug: string; items: PublicModeratorRow[] }> {
  const db = client ?? getAppPool();

  const catRes = await db.query<{ id: string; slug: string; status: string }>(
    `SELECT "id"::text, "slug", "status"
     FROM "categories"
     WHERE "id" = $1`,
    [categoryId],
  );
  const cat = catRes.rows[0];
  if (!cat || cat.status !== "active") {
    throw new AppError("NOT_FOUND", { message: "分类不存在或已停用" });
  }

  const res = await db.query<{
    user_id: string;
    username: string;
    display_name: string;
    avatar_id: string | null;
    public_note: string | null;
    starts_at: Date;
    ends_at: Date;
  }>(
    `SELECT
       ms."user_id"::text,
       u."username",
       u."display_name",
       u."avatar_id"::text,
       ms."public_note",
       ms."starts_at",
       ms."ends_at"
     FROM "moderator_scopes" ms
     INNER JOIN "users" u ON u."id" = ms."user_id"
     WHERE ms."category_id" = $1
       AND ms."state" = 'active'
       AND ms."starts_at" <= $2
       AND ms."ends_at" > $2
       AND u."status" NOT IN ('banned', 'closing', 'erased')
     ORDER BY ms."starts_at" ASC, ms."id" ASC`,
    [cat.id, now],
  );

  const items: PublicModeratorRow[] = res.rows.map((r) => ({
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name,
    avatarUrl: r.avatar_id ? `/api/uploads/${r.avatar_id}` : null,
    categorySlug: cat.slug,
    publicNote: r.public_note ? r.public_note.slice(0, 200) : null,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
  }));

  return { categorySlug: cat.slug, items };
}

/**
 * 读取当前用户在指定主题下的可执行动作枚举（docs/21, docs/23，返回 private, no-store）。
 * - isOp 严格由 topics.author_id === actor.id 实时派生，绝不信任客户端参数
 * - isModerator 仅在当前主题所属分类持有有效任期 moderator_scopes 时为 true（跨区不显版主签）
 * - 版主看本人主题时 recusal=true，仅展示楼主工具和 transfer（回避）
 */
export async function getTopicActions(params: {
  actor: AuthActor;
  topicId: string;
  now?: Date;
  client?: DbQueryable;
}): Promise<ActionsDto> {
  const db = params.client ?? getAppPool();
  const now = params.now ?? new Date();

  const topicRes = await db.query<{
    id: string;
    category_id: string;
    author_id: string;
    status: string;
    locked: boolean;
    reply_count: string;
    version: string;
    is_qa: boolean;
  }>(
    `SELECT
       t."id"::text,
       t."category_id"::text,
       t."author_id"::text,
       t."status",
       t."locked",
       t."reply_count"::text,
       t."version"::text,
       c."is_qa"
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE t."id" = $1`,
    [params.topicId],
  );
  const topic = topicRes.rows[0];
  if (!topic) {
    throw new AppError("NOT_FOUND", { message: "主题不存在" });
  }

  const version = Number(topic.version);

  // 未登录访客仅返回空动作
  if (!params.actor.id || params.actor.role === "guest") {
    if (topic.status !== "published") {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
    return {
      isOp: false,
      isModerator: false,
      recusal: false,
      actions: [],
      version,
    };
  }

  const isOp = deriveIsOp(params.actor, { authorId: topic.author_id });

  // 实时读取用户角色/状态/MFA
  const userRes = await db.query<{
    role: AuthActor["role"];
    status: AuthActor["status"];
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
    [params.actor.id],
  );
  const userRow = userRes.rows[0];
  if (!userRow || userRow.status === "erased" || userRow.status === "closing") {
    return { isOp: false, isModerator: false, recusal: false, actions: [], version };
  }

  // 本区在任版主实时判定（绝不跨区展示，也不信任 role 缓存）
  const activeScope = await getUserActiveScopeInCategory(
    db,
    params.actor.id,
    topic.category_id,
    now,
  );
  const isAdminOrOwner = userRow.role === "admin" || userRow.role === "owner";
  const isModerator = Boolean(activeScope);

  // 非公开主题：仅作者、本区有效版主（已启二步）、管理员（已启二步）可见
  if (topic.status !== "published") {
    const canSeeHidden =
      isOp ||
      (isAdminOrOwner && userRow.mfa_enabled) ||
      (isModerator && userRow.mfa_enabled && activeScope!.permissions.includes("review"));
    if (!canSeeHidden) {
      throw new AppError("NOT_FOUND", { message: "主题不存在或不可见" });
    }
  }

  const recusal = isOp && (isModerator || isAdminOrOwner);
  const actions: TopicAction[] = [];

  if (userRow.status === "banned") {
    return { isOp, isModerator, recusal, actions: [], version };
  }

  const canActAsNormal = userRow.status === "active";

  // 1. 楼主专属工具（按当前状态实时计算）
  if (isOp && canActAsNormal) {
    if (topic.status === "published" || topic.status === "pending_review") {
      actions.push("edit");
    }
    if (topic.status === "published" && !topic.locked) {
      actions.push("append");
      actions.push("recommend");
      if (topic.is_qa) {
        actions.push("accept");
      }
      // 发起抽奖（如无活跃评论活动且符合主题条件）
      const activeGaRes = await db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
         FROM "giveaways"
         WHERE "topic_id" = $1
           AND "entry_mode" IN ('comment', 'phrase', 'keyword')
           AND "state" = ANY($2::text[])`,
        [topic.id, [...ACTIVE_GIVEAWAY_STATES]],
      );
      if (Number(activeGaRes.rows[0]?.cnt ?? 0) === 0) {
        actions.push("hostGiveaway");
      }
    }
    if (topic.status === "published" && Number(topic.reply_count) === 0) {
      actions.push("withdraw");
    }
    if (topic.status === "published" || topic.status === "locked") {
      actions.push("request");
    }
  }

  // 2. 管理权限动作：如果本人是楼主，严格执行回避（仅给 transfer，绝不给 review/lock/move/feature/pin）
  if (recusal) {
    actions.push("transfer");
  } else if (userRow.mfa_enabled && (isModerator || isAdminOrOwner)) {
    const perms = new Set(activeScope?.permissions ?? []);
    if (isAdminOrOwner || perms.has("review")) actions.push("review");
    if (isAdminOrOwner || perms.has("lock")) actions.push("lock");
    if (isAdminOrOwner || perms.has("move")) actions.push("move");
    if (isAdminOrOwner || perms.has("feature")) actions.push("feature");
    if (isAdminOrOwner || perms.has("pin")) actions.push("pin");
    if (isAdminOrOwner || perms.has("report")) actions.push("transfer");
  }

  // 3. 普通成员举报入口（任何非封禁登录用户均可提交举报）
  if (topic.status === "published") {
    actions.push("report");
  }

  return {
    isOp,
    isModerator,
    recusal,
    actions: [...new Set(actions)],
    version,
  };
}

/**
 * 读取主题追加说明列表（仅公开态）。
 */
export async function listTopicUpdates(
  topicId: string,
  client?: DbQueryable,
): Promise<TopicUpdateItem[]> {
  const db = client ?? getAppPool();
  const res = await db.query<{
    id: string;
    topic_id: string;
    author_id: string;
    version: string;
    body_md: string;
    body_html: string;
    status: string;
    published_at: Date | null;
    created_at: Date;
  }>(
    `SELECT
       "id"::text,
       "topic_id"::text,
       "author_id"::text,
       "version"::text,
       "body_md",
       "body_html",
       "status",
       "published_at",
       "created_at"
     FROM "topic_updates"
     WHERE "topic_id" = $1 AND "status" = 'published'
     ORDER BY "created_at" ASC, "id" ASC`,
    [topicId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    topicId: r.topic_id,
    authorId: r.author_id,
    version: Number(r.version),
    bodyMd: r.body_md,
    bodyHtml: r.body_html,
    status: r.status,
    publishedAt: r.published_at ? r.published_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));
}

/**
 * 楼主追加说明（M4-16，R006）：
 * - 1–1000 字，共用 renderMarkdown 安全渲染与外链跳转
 * - 站点当地自然日每主题最多 3 条（第 4 次拒绝，保留用户输入）
 * - 锁帖/隐藏/非 published 拒绝
 * - 原文不变、不顶帖（不修改 topics.last_bump_at / reply_count / last_floor）
 */
export async function createTopicUpdate(params: {
  actor: AuthActor;
  topicId: string;
  body: string;
  requestId: string;
  now?: Date;
  appUrl?: string;
}): Promise<{ id: string; version: number; status: "published"; createdAt: string; bodyHtml: string; remainingToday: number }> {
  const topicAuthorCfg = await getEffectiveRuntimeSection("topicAuthor");
  const maxUpdateChars = topicAuthorCfg.maxUpdateChars ?? TOPIC_UPDATE_MAX_CHARS;
  const maxUpdatesPerDay = topicAuthorCfg.maxUpdatesPerDay ?? MAX_TOPIC_UPDATES_PER_DAY;
  // 仅允许将 CRLF 归一化为 LF，保留首行四空格缩进、Tab 与末尾硬换行
  const bodyMd = params.body.replace(/\r\n/g, "\n");
  const trimmedCount = [...bodyMd.trim()].length;
  const charCount = [...bodyMd].length;
  if (trimmedCount < 1 || charCount > maxUpdateChars) {
    throw new AppError("VALIDATION_ERROR", {
      message: `追加说明长度须为 1–${maxUpdateChars} 个字符`,
      details: { field: "body", min: 1, max: maxUpdateChars },
    });
  }

  const now = params.now ?? new Date();
  const rendered = await renderMarkdown(bodyMd, { appUrl: params.appUrl, isPreview: false });

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      author_id: string;
      category_id: string;
      status: string;
      locked: boolean;
    }>(
      `SELECT "id"::text, "author_id"::text, "category_id"::text, "status", "locked"
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在" });
    }

    await assertAuthorized(
      params.actor,
      "topic:append",
      { authorId: topic.author_id, categoryId: topic.category_id },
      { now, client },
    );

    if (topic.status !== "published") {
      throw new AppError("FORBIDDEN", {
        message: "当前主题未处于公开状态，无法追加说明",
      });
    }
    if (topic.locked) {
      throw new AppError("FORBIDDEN", {
        message: "主题已锁定，无法追加说明",
      });
    }

    const { dayKey, startUtc, endUtc } = getLocalDayBoundsUtc(now);
    const countRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt
       FROM "topic_updates"
       WHERE "topic_id" = $1
         AND "created_at" >= $2
         AND "created_at" < $3
         AND "status" IN ('published', 'pending_review')`,
      [topic.id, startUtc, endUtc],
    );
    const usedToday = Number(countRes.rows[0]?.cnt ?? 0);
    if (usedToday >= maxUpdatesPerDay) {
      throw new AppError("RATE_LIMITED", {
        message: `每个主题每日最多追加 ${maxUpdatesPerDay} 条说明，请明日再试（已保留您的输入）`,
        details: { dayKey, limit: maxUpdatesPerDay, used: usedToday },
      });
    }

    const inserted = await client.query<{ id: string; version: string; created_at: Date }>(
      `INSERT INTO "topic_updates"
         ("topic_id", "author_id", "body_md", "body_html", "render_version", "status", "published_at", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, 'published', $6, $6, $6)
       RETURNING "id"::text, "version"::text, "created_at"`,
      [topic.id, params.actor.id!, bodyMd, rendered.html, RENDER_VERSION, now],
    );
    const updateId = inserted.rows[0]!.id;
    const version = Number(inserted.rows[0]!.version);

    let finalHtml = rendered.html;
    if (rendered.outboundLinks.length > 0) {
      const jumpMap = await createOutboundLinks(client, {
        sourceType: "update",
        sourceId: updateId,
        sourceVersion: version,
        links: rendered.outboundLinks,
      });
      finalHtml = applyOutboundJumpMap(finalHtml, jumpMap);
    }
    finalHtml = ensureHtmlAnchorScope(finalHtml, `u-${updateId}`);
    if (finalHtml !== rendered.html) {
      await client.query(
        `UPDATE "topic_updates" SET "body_html" = $2 WHERE "id" = $1`,
        [updateId, finalHtml],
      );
    }

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'topic.update.create', $2, '楼主追加说明', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id!,
        `topic:${topic.id}/update:${updateId}`,
        JSON.stringify({ topicId: topic.id, updateId, chars: charCount, dayKey }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.updated_append', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `topic.updated_append:${topic.id}:${updateId}`,
        topic.id,
        JSON.stringify({ topicId: topic.id, updateId, authorId: params.actor.id! }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: updateId,
      version,
      status: "published",
      createdAt: inserted.rows[0]!.created_at.toISOString(),
      bodyHtml: finalHtml,
      remainingToday: maxUpdatesPerDay - usedToday - 1,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 楼主推荐回复（M4-16，R004–R005）：
 * - 需 If-Match 乐观锁
 * - 传 commentId 设置推荐（最多 1 条），不传/空对象撤销推荐
 * - 仅限他人、公开、未折叠、非降权、非纯口令楼层
 * - 不改变排序、热分、XP 或中奖概率
 */
export async function setTopicRecommendation(params: {
  actor: AuthActor;
  topicId: string;
  commentId?: string;
  ifMatchHeader: string | null | undefined;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: string; recommendedId: string | null }> {
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      author_id: string;
      category_id: string;
      status: string;
      recommended_id: string | null;
      version: string;
    }>(
      `SELECT "id"::text, "author_id"::text, "category_id"::text, "status", "recommended_id"::text, "version"::text
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在" });
    }

    await assertAuthorized(
      params.actor,
      "topic:recommend",
      { authorId: topic.author_id, categoryId: topic.category_id },
      { now, client },
    );

    const currentVersion = Number(topic.version);
    assertIfMatch(params.ifMatchHeader, currentVersion);

    if (topic.status !== "published") {
      throw new AppError("FORBIDDEN", { message: "仅公开主题可设置或撤销推荐回复" });
    }

    let nextRecommendedId: string | null = null;
    if (params.commentId) {
      const cmRes = await client.query<{
        id: string;
        topic_id: string;
        author_id: string;
        status: string;
        collapsed: boolean;
        demoted: boolean;
        activity_phrase: boolean;
      }>(
        `SELECT
           "id"::text, "topic_id"::text, "author_id"::text,
           "status", "collapsed", "demoted", "activity_phrase"
         FROM "comments"
         WHERE "id" = $1`,
        [params.commentId],
      );
      const cm = cmRes.rows[0];
      if (!cm || cm.topic_id !== topic.id) {
        throw new AppError("NOT_FOUND", { message: "回复不存在或不属于当前主题" });
      }
      if (cm.author_id === topic.author_id) {
        throw new AppError("VALIDATION_ERROR", {
          message: "不能推荐楼主自己的回复",
          details: { field: "commentId" },
        });
      }
      if (cm.status !== "published" || cm.collapsed || cm.demoted || cm.activity_phrase) {
        throw new AppError("VALIDATION_ERROR", {
          message: "仅可推荐公开、未折叠、非降权且非纯活动口令的他人回复",
          details: { field: "commentId" },
        });
      }
      nextRecommendedId = cm.id;
    }

    const updated = await client.query<{ version: string }>(
      `UPDATE "topics"
       SET "recommended_id" = $2,
           "version" = "version" + 1,
           "updated_at" = $3
       WHERE "id" = $1
       RETURNING "version"::text`,
      [topic.id, nextRecommendedId, now],
    );
    const nextVersion = Number(updated.rows[0]!.version);

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
      [
        params.actor.id!,
        nextRecommendedId ? "topic.recommend.set" : "topic.recommend.clear",
        `topic:${topic.id}`,
        nextRecommendedId ? "楼主推荐回复" : "楼主取消推荐回复",
        JSON.stringify({
          before: { recommendedId: topic.recommended_id },
          after: { recommendedId: nextRecommendedId },
        }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.recommended_changed', $2, $3, $4::jsonb, 'pending', 0, $5)`,
      [
        `topic.recommended_changed:${topic.id}:v${nextVersion}`,
        topic.id,
        String(nextVersion),
        JSON.stringify({
          topicId: topic.id,
          recommendedId: nextRecommendedId,
          previousRecommendedId: topic.recommended_id,
        }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: topic.id,
      version: nextVersion,
      status: topic.status,
      recommendedId: nextRecommendedId,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 楼主提交主题管理申请（M4-16，R007）：
 * - kind: lock/unlock/remove/move/pin/feature
 * - 仅 move 需 targetCategoryId
 * - 同一 (topic_id, kind) 同时至多 1 条 submitted（DB 部分唯一兜底）
 */
export async function createTopicRequest(params: {
  actor: AuthActor;
  topicId: string;
  kind: TopicRequestKind;
  targetCategoryId?: string;
  reason: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: "submitted"; kind: TopicRequestKind }> {
  const now = params.now ?? new Date();
  const reason = params.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError("VALIDATION_ERROR", {
      message: "申请原因须为 5–500 个字符",
      details: { field: "reason" },
    });
  }
  if (params.kind === "move" && !params.targetCategoryId) {
    throw new AppError("VALIDATION_ERROR", {
      message: "移区申请必须指定 targetCategoryId",
      details: { field: "targetCategoryId" },
    });
  }
  if (params.kind !== "move" && params.targetCategoryId) {
    throw new AppError("VALIDATION_ERROR", {
      message: "仅 move 申请允许指定 targetCategoryId",
      details: { field: "targetCategoryId" },
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const topicRes = await client.query<{
      id: string;
      author_id: string;
      category_id: string;
      status: string;
    }>(
      `SELECT "id"::text, "author_id"::text, "category_id"::text, "status"
       FROM "topics"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicId],
    );
    const topic = topicRes.rows[0];
    if (!topic) {
      throw new AppError("NOT_FOUND", { message: "主题不存在" });
    }

    await assertAuthorized(
      params.actor,
      "topic:request",
      { authorId: topic.author_id, categoryId: topic.category_id },
      { now, client },
    );

    if (params.kind === "move" && params.targetCategoryId) {
      if (params.targetCategoryId === topic.category_id) {
        throw new AppError("VALIDATION_ERROR", {
          message: "目标分类不能与当前分类相同",
          details: { field: "targetCategoryId" },
        });
      }
      const catRes = await client.query<{ id: string; status: string }>(
        `SELECT "id"::text, "status" FROM "categories" WHERE "id" = $1`,
        [params.targetCategoryId],
      );
      if (!catRes.rows[0] || catRes.rows[0].status !== "active") {
        throw new AppError("VALIDATION_ERROR", {
          message: "目标分类不存在或已停用",
          details: { field: "targetCategoryId" },
        });
      }
    }

    let inserted: { rows: Array<{ id: string; version: string }> };
    try {
      inserted = await client.query<{ id: string; version: string }>(
        `INSERT INTO "topic_requests"
           ("topic_id", "author_id", "kind", "target_category_id", "status", "reason", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, 'submitted', $5, $6, $6)
         RETURNING "id"::text, "version"::text`,
        [topic.id, params.actor.id!, params.kind, params.targetCategoryId ?? null, reason, now],
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("VERSION_CONFLICT", {
          message: "该主题已有一条同类型的待处理申请，请先等待处理或撤回后重提",
          details: { topicId: topic.id, kind: params.kind },
        });
      }
      throw err;
    }

    const reqId = inserted.rows[0]!.id;
    const version = Number(inserted.rows[0]!.version);

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'topic.request.create', $2, $3, $4::jsonb, $5, 'ok')`,
      [
        params.actor.id!,
        `topic_request:${reqId}`,
        reason,
        JSON.stringify({
          topicId: topic.id,
          kind: params.kind,
          targetCategoryId: params.targetCategoryId ?? null,
        }),
        params.requestId,
      ],
    );

    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at")
       VALUES ($1, 'topic.request_submitted', $2, 1, $3::jsonb, 'pending', 0, $4)`,
      [
        `topic.request_submitted:${reqId}`,
        topic.id,
        JSON.stringify({
          requestId: reqId,
          topicId: topic.id,
          authorId: params.actor.id!,
          kind: params.kind,
          categoryId: topic.category_id,
        }),
        now,
      ],
    );

    await client.query("COMMIT");
    return {
      id: reqId,
      version,
      status: "submitted",
      kind: params.kind,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 楼主查看自己的主题申请列表。
 */
export async function listMyTopicRequests(params: {
  actor: AuthActor;
  status?: "submitted" | "accepted" | "rejected" | "withdrawn";
  page?: number;
  pageSize?: number;
}): Promise<{
  items: TopicRequestItem[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
  const offset = (page - 1) * pageSize;
  const db = getAppPool();

  const conditions = [`r."author_id" = $1`];
  const values: unknown[] = [params.actor.id];
  if (params.status) {
    values.push(params.status);
    conditions.push(`r."status" = $${values.length}`);
  }
  const whereClause = conditions.join(" AND ");

  const countRes = await db.query<{ cnt: string }>(
    `SELECT count(*)::text AS cnt FROM "topic_requests" r WHERE ${whereClause}`,
    values,
  );
  const total = Number(countRes.rows[0]?.cnt ?? 0);

  const listValues = [...values, pageSize, offset];
  const res = await db.query<{
    id: string;
    topic_id: string;
    topic_title: string;
    author_id: string;
    kind: TopicRequestKind;
    target_category_id: string | null;
    target_category_name: string | null;
    status: "submitted" | "accepted" | "rejected" | "withdrawn";
    reason: string;
    decision_reason: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT
       r."id"::text,
       r."topic_id"::text,
       t."title" AS topic_title,
       r."author_id"::text,
       r."kind",
       r."target_category_id"::text,
       c."name" AS target_category_name,
       r."status",
       r."reason",
       r."decision_reason",
       r."created_at",
       r."updated_at"
     FROM "topic_requests" r
     INNER JOIN "topics" t ON t."id" = r."topic_id"
     LEFT JOIN "categories" c ON c."id" = r."target_category_id"
     WHERE ${whereClause}
     ORDER BY r."created_at" DESC, r."id" DESC
     LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
    listValues,
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      topicId: r.topic_id,
      topicTitle: r.topic_title,
      authorId: r.author_id,
      kind: r.kind,
      targetCategoryId: r.target_category_id,
      targetCategoryName: r.target_category_name,
      status: r.status,
      reason: r.reason,
      decisionReason: r.decision_reason,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    page,
    pageSize,
    hasMore: offset + res.rows.length < total,
    total,
  };
}

/**
 * 楼主撤回自己的未决主题申请（R007：撤回后可重提）。
 */
export async function withdrawTopicRequest(params: {
  actor: AuthActor;
  topicRequestId: string;
  requestId: string;
  now?: Date;
}): Promise<{ id: string; version: number; status: "withdrawn" }> {
  if (!params.actor.id) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  const now = params.now ?? new Date();
  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query<{
      id: string;
      topic_id: string;
      author_id: string;
      kind: TopicRequestKind;
      status: string;
      version: string;
    }>(
      `SELECT "id"::text, "topic_id"::text, "author_id"::text, "kind", "status", "version"::text
       FROM "topic_requests"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.topicRequestId],
    );
    const row = existing.rows[0];
    if (!row || row.author_id !== params.actor.id) {
      throw new AppError("NOT_FOUND", { message: "未找到对应的主题申请" });
    }
    if (row.status !== "submitted") {
      throw new AppError("VERSION_CONFLICT", {
        message: "仅待处理的申请可撤回",
        details: { currentStatus: row.status },
      });
    }

    const updated = await client.query<{ version: string }>(
      `UPDATE "topic_requests"
       SET "status" = 'withdrawn',
           "version" = "version" + 1,
           "updated_at" = $2
       WHERE "id" = $1
       RETURNING "version"::text`,
      [row.id, now],
    );
    const nextVersion = Number(updated.rows[0]!.version);

    await client.query(
      `INSERT INTO "audit"
         ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
       VALUES ($1, 'topic.request.withdraw', $2, '楼主撤回管理申请', $3::jsonb, $4, 'ok')`,
      [
        params.actor.id,
        `topic_request:${row.id}`,
        JSON.stringify({ topicId: row.topic_id, kind: row.kind }),
        params.requestId,
      ],
    );

    await client.query("COMMIT");
    return {
      id: row.id,
      version: nextVersion,
      status: "withdrawn",
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 辅助校验：某用户是否仍是指定分类的活跃版主（供其他模块复用）。
 */
export async function isActiveModeratorInCategory(
  client: PoolClient | DbQueryable,
  userId: string,
  categoryId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const scope = await getUserActiveScopeInCategory(client, userId, categoryId, now);
  return scope !== null;
}

/**
 * 校验用户是否为目标管理员或本区版主，保留给未来需要按分类查权限时使用。
 */
export async function canModerateTopic(
  actor: AuthActor,
  topic: { authorId: string; categoryId: string },
  action: "mod:review" | "mod:lock" | "mod:move" | "mod:pin" | "mod:feature",
  now: Date = new Date(),
): Promise<boolean> {
  const res = await authorize(actor, action, topic, { now });
  return res.allowed;
}
