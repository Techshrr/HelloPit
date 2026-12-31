import { getAppPool } from "@/db/client";
import { TopicWorkDraftPartialSchema, type TopicWorkDraftPartial } from "@/contracts/works";
import { stripCodeCiteDirectives } from "@/lib/code-cite";
import { hydrateCodeCitationsBatch } from "./code-cite-resolve";
import {
  COMMENT_PAGE_SIZE,
  HOT_COMMENT_LIMIT,
  HOT_COMMENT_THRESHOLD,
  MAX_CATEGORY_PINS,
  MAX_GLOBAL_PINS,
  TOPIC_PAGE_SIZE,
  floorToPage,
  mergePinnedIds,
  pageFloorRange,
} from "./pagination";
import { formatAbsoluteTime, formatRelativeTime } from "./time";
import type {
  AnnouncementBanner,
  AuthorBadgeInfo,
  CategoryItem,
  DraftListItem,
  FloorCommentItem,
  FloorEntry,
  FloorSummaryCard,
  LocateCommentPageResult,
  ModeratorDirectoryEntry,
  TagItem,
  TocHeading,
  TopicBoardResult,
  TopicDetailViewModel,
  TopicRowItem,
  TopicSort,
} from "./types";

function stripToPlainExcerpt(md: string, maxLen = 160): string {
  const cleaned = stripCodeCiteDirectives(md)
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " [图片] ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...cleaned];
  if (chars.length <= maxLen) return cleaned;
  return `${chars.slice(0, maxLen).join("")}…`;
}

function normalizeToc(raw: unknown): TocHeading[] {
  if (!Array.isArray(raw)) return [];
  const items: TocHeading[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id =
      typeof obj.id === "string" && obj.id
        ? obj.id
        : typeof obj.slug === "string" && obj.slug
          ? obj.slug
          : null;
    const label =
      typeof obj.label === "string" && obj.label
        ? obj.label
        : typeof obj.text === "string" && obj.text
          ? obj.text
          : null;
    const levelRaw = Number(obj.level);
    if (!id || !label) continue;
    items.push({
      id,
      label: label.slice(0, 120),
      level: levelRaw === 3 ? 3 : 2,
    });
  }
  return items.slice(0, 100);
}

/**
 * 读取启用分类与常用标签（侧边栏、发帖器共用）。
 */
export async function getCategoriesAndPopularTags(): Promise<{
  categories: CategoryItem[];
  popularTags: TagItem[];
}> {
  const pool = getAppPool();
  const [catRes, tagRes] = await Promise.all([
    pool.query<{
      id: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      color: string;
      position: number;
      is_qa: boolean;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "name", "description", "icon", "color", "position", "is_qa", "status"
       FROM "categories"
       WHERE "status" = 'active'
       ORDER BY "position" ASC, "id" ASC`,
    ),
    pool.query<{
      id: string;
      slug: string;
      name: string;
      usage: number;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "name", "usage", "status"
       FROM "tags"
       WHERE "status" = 'active'
       ORDER BY "usage" DESC, "id" ASC
       LIMIT 16`,
    ),
  ]);

  return {
    categories: catRes.rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      description: r.description,
      icon: r.icon,
      color: r.color,
      position: r.position,
      isQa: r.is_qa,
      status: r.status,
    })),
    popularTags: tagRes.rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      usage: r.usage,
      status: r.status,
    })),
  };
}

async function getActiveAnnouncement(
  categoryId?: string | null,
): Promise<AnnouncementBanner | null> {
  const pool = getAppPool();
  const res = categoryId
    ? await pool.query<{
        id: string;
        title: string;
        body_md: string;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT "id"::text, "title", "body_md", "starts_at", "ends_at"
         FROM "announcements"
         WHERE "status" = 'published'
           AND "starts_at" <= now()
           AND "ends_at" > now()
           AND ("category_id" IS NULL OR "category_id" = $1)
         ORDER BY ("category_id" IS NOT NULL) DESC, "starts_at" DESC, "id" DESC
         LIMIT 1`,
        [categoryId],
      )
    : await pool.query<{
        id: string;
        title: string;
        body_md: string;
        starts_at: Date;
        ends_at: Date;
      }>(
        `SELECT "id"::text, "title", "body_md", "starts_at", "ends_at"
         FROM "announcements"
         WHERE "status" = 'published'
           AND "starts_at" <= now()
           AND "ends_at" > now()
           AND "category_id" IS NULL
         ORDER BY "starts_at" DESC, "id" DESC
         LIMIT 1`,
      );

  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    bodyMd: row.body_md,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
  };
}

async function getCategoryModerators(
  categoryId: string,
): Promise<ModeratorDirectoryEntry[]> {
  const pool = getAppPool();
  const res = await pool.query<{
    user_id: string;
    username: string;
    display_name: string;
    ends_at: Date;
    public_note: string | null;
  }>(
    `SELECT
       ms."user_id"::text,
       u."username",
       u."display_name",
       ms."ends_at",
       ms."public_note"
     FROM "moderator_scopes" ms
     INNER JOIN "users" u ON u."id" = ms."user_id"
     WHERE ms."category_id" = $1
       AND ms."state" = 'active'
       AND ms."starts_at" <= now()
       AND ms."ends_at" > now()
       AND u."status" NOT IN ('banned', 'closing', 'erased')
     ORDER BY ms."starts_at" ASC, ms."id" ASC`,
    [categoryId],
  );
  return res.rows.map((r) => ({
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name,
    endsAt: r.ends_at.toISOString(),
    publicNote: r.public_note,
  }));
}

interface RawTopicRow {
  id: string;
  title: string;
  category_id: string;
  category_name: string;
  category_slug: string;
  category_color: string;
  author_id: string;
  author_name: string;
  author_username: string;
  author_level: number | null;
  author_show_level: boolean | null;
  reply_count: string;
  last_visible_floor: string | null;
  last_bump_at: Date | null;
  published_at: Date | null;
  created_at: Date;
  pin_scope: string | null;
  pin_until: Date | null;
  featured: boolean;
  locked: boolean;
  ai_assisted: boolean;
  kind: string;
  accepted_id: string | null;
}

async function hydrateTopicRows(
  rows: RawTopicRow[],
  now: Date,
  timezone?: string,
  viewerId?: string | null,
): Promise<TopicRowItem[]> {
  if (rows.length === 0) return [];
  const pool = getAppPool();
  const topicIds = rows.map((r) => r.id);

  const [tagsRes, readStatesRes] = await Promise.all([
    pool.query<{
      topic_id: string;
      slug: string;
      name: string;
    }>(
      `SELECT tt."topic_id"::text, tg."slug", tg."name"
       FROM "topic_tags" tt
       INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
       WHERE tt."topic_id" = ANY($1::bigint[])
         AND tg."status" = 'active'
       ORDER BY tt."id" ASC`,
      [topicIds],
    ),
    viewerId
      ? pool
          .query<{ topic_id: string; last_read_floor: string }>(
            `SELECT "topic_id"::text, "last_read_floor"::text
             FROM "topic_read_states"
             WHERE "user_id" = $1 AND "topic_id" = ANY($2::bigint[])`,
            [viewerId, topicIds],
          )
          .catch(() => ({ rows: [] as Array<{ topic_id: string; last_read_floor: string }> }))
      : Promise.resolve({ rows: [] as Array<{ topic_id: string; last_read_floor: string }> }),
  ]);

  const tagMap = new Map<string, Array<{ slug: string; name: string }>>();
  for (const t of tagsRes.rows) {
    const arr = tagMap.get(t.topic_id) ?? [];
    arr.push({ slug: t.slug, name: t.name });
    tagMap.set(t.topic_id, arr);
  }

  const readFloorMap = new Map<string, number>();
  for (const rs of readStatesRes.rows) {
    readFloorMap.set(rs.topic_id, Number(rs.last_read_floor));
  }

  return rows.map((r) => {
    const activeDate = r.last_bump_at ?? r.published_at ?? r.created_at;
    const isPinned =
      (r.pin_scope === "global" || r.pin_scope === "category") &&
      (r.pin_until === null || r.pin_until.getTime() > now.getTime());
    const lastVisibleFloor = r.last_visible_floor ? Number(r.last_visible_floor) : null;
    const lastReadFloor = viewerId ? readFloorMap.get(r.id) : undefined;
    const hasUnread =
      viewerId && lastVisibleFloor !== null
        ? lastVisibleFloor > (lastReadFloor ?? 0)
        : undefined;

    return {
      id: r.id,
      title: r.title,
      categoryId: r.category_id,
      categoryName: r.category_name,
      categorySlug: r.category_slug,
      categoryColor: r.category_color,
      authorId: r.author_id,
      authorName: r.author_name,
      authorUsername: r.author_username,
      authorLevel: r.author_show_level ? r.author_level : null,
      replyCount: Number(r.reply_count),
      lastVisibleFloor,
      ...(lastReadFloor !== undefined ? { lastReadFloor } : {}),
      ...(hasUnread !== undefined ? { hasUnread } : {}),
      lastActivityIso: activeDate.toISOString(),
      lastActivityLabel: formatRelativeTime(activeDate, now, timezone),
      lastActivityAbs: formatAbsoluteTime(activeDate, timezone),
      pinned: isPinned,
      pinScope: isPinned ? (r.pin_scope as "global" | "category") : null,
      featured: r.featured,
      locked: r.locked,
      aiAssisted: r.ai_assisted,
      isQa: r.kind === "qa",
      solved: r.accepted_id !== null,
      tags: tagMap.get(r.id) ?? [],
    };
  });
}

/**
 * 论坛首页 / 分类页 / 标签页主题榜单 SSR 查询（固定 35 条/页）。
 * - active：全站置顶(<=3) + 分区置顶(<=3) 合并去重并计入 35，其余按 last_bump_at DESC, id DESC
 * - latest：按 published_at DESC, id DESC
 * - hot：近 7 日公开内容按 2×独立回复者数 + 赞数 + 3×打赏人数 降序，平局按 last_bump_at, id
 * - featured：仅 featured=true
 */
export async function listTopicsForBoard(params: {
  sort: TopicSort;
  page: number;
  categorySlug?: string;
  tagSlug?: string;
  unanswered?: boolean;
  participated?: boolean;
  viewerId?: string | null;
  timezone?: string;
}): Promise<TopicBoardResult> {
  const pool = getAppPool();
  const now = new Date();
  const { categories, popularTags } = await getCategoriesAndPopularTags();

  const baseEmpty: TopicBoardResult = {
    kind: "ok",
    page: params.page,
    pageSize: TOPIC_PAGE_SIZE,
    total: 0,
    totalPages: 1,
    sort: params.sort,
    items: [],
    categories,
    popularTags,
    announcement: null,
  };

  let activeCategory: CategoryItem | null = null;
  let categoryModerators: ModeratorDirectoryEntry[] = [];
  if (params.categorySlug) {
    const catRes = await pool.query<{
      id: string;
      slug: string;
      name: string;
      description: string;
      icon: string;
      color: string;
      position: number;
      is_qa: boolean;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "name", "description", "icon", "color", "position", "is_qa", "status"
       FROM "categories"
       WHERE "slug" = $1`,
      [params.categorySlug],
    );
    const cat = catRes.rows[0];
    if (!cat) {
      const aliasRes = await pool.query<{ canonical_slug: string }>(
        `SELECT "canonical_slug" FROM "aliases" WHERE "kind" = 'category' AND "slug" = $1 LIMIT 1`,
        [params.categorySlug],
      );
      if (aliasRes.rows[0]) {
        return {
          ...baseEmpty,
          kind: "redirect",
          redirectSlug: aliasRes.rows[0].canonical_slug,
        };
      }
      return { ...baseEmpty, kind: "not_found" };
    }
    activeCategory = {
      id: cat.id,
      slug: cat.slug,
      name: cat.name,
      description: cat.description,
      icon: cat.icon,
      color: cat.color,
      position: cat.position,
      isQa: cat.is_qa,
      status: cat.status,
    };
    categoryModerators = await getCategoryModerators(cat.id);
  }

  let activeTag: TagItem | null = null;
  if (params.tagSlug) {
    const tagRes = await pool.query<{
      id: string;
      slug: string;
      name: string;
      usage: number;
      status: string;
    }>(
      `SELECT "id"::text, "slug", "name", "usage", "status"
       FROM "tags"
       WHERE "slug" = $1`,
      [params.tagSlug],
    );
    const tag = tagRes.rows[0];
    if (!tag) {
      const aliasRes = await pool.query<{ canonical_slug: string }>(
        `SELECT "canonical_slug" FROM "aliases" WHERE "kind" = 'tag' AND "slug" = $1 LIMIT 1`,
        [params.tagSlug],
      );
      if (aliasRes.rows[0]) {
        return {
          ...baseEmpty,
          kind: "redirect",
          redirectSlug: aliasRes.rows[0].canonical_slug,
        };
      }
      return { ...baseEmpty, kind: "not_found" };
    }
    activeTag = {
      id: tag.id,
      slug: tag.slug,
      name: tag.name,
      usage: tag.usage,
      status: tag.status,
    };
  }

  // 查询关注状态与公告
  const [announcement, followRes] = await Promise.all([
    getActiveAnnouncement(activeCategory?.id ?? null),
    params.viewerId && (activeCategory || activeTag)
      ? pool.query(
          `SELECT 1 FROM "follows"
           WHERE "user_id" = $1 AND "kind" = $2 AND "resource_id" = $3
           LIMIT 1`,
          [
            params.viewerId,
            activeCategory ? "category" : "tag",
            activeCategory ? activeCategory.id : activeTag!.id,
          ],
        )
      : Promise.resolve({ rows: [] }),
  ]);
  const viewerFollowing = followRes.rows.length > 0;

  // 构建基础过滤条件
  const baseWhere: string[] = [`t."status" IN ('published', 'locked')`];
  const baseValues: unknown[] = [];

  if (activeCategory) {
    baseValues.push(activeCategory.id);
    baseWhere.push(`t."category_id" = $${baseValues.length}`);
  }
  if (activeTag) {
    baseValues.push(activeTag.id);
    baseWhere.push(
      `EXISTS (SELECT 1 FROM "topic_tags" tt WHERE tt."topic_id" = t."id" AND tt."tag_id" = $${baseValues.length})`,
    );
  }
  if (params.sort === "featured") {
    baseWhere.push(`t."featured" = true`);
  }
  if (params.unanswered) {
    baseWhere.push(`t."reply_count" = 0`);
  }
  if (params.participated) {
    if (params.viewerId) {
      baseValues.push(params.viewerId);
      const viewerParam = `$${baseValues.length}`;
      baseWhere.push(
        `(t."author_id" = ${viewerParam} OR EXISTS (
          SELECT 1 FROM "comments" c_part
          WHERE c_part."topic_id" = t."id"
            AND c_part."author_id" = ${viewerParam}
            AND c_part."status" = 'published'
        ))`,
      );
    } else {
      baseWhere.push(`1 = 0`);
    }
  }
  if (params.sort === "hot") {
    baseWhere.push(
      `(COALESCE(t."published_at", t."created_at") >= now() - interval '7 days'
        OR EXISTS (
          SELECT 1 FROM "comments" c_hot
          WHERE c_hot."topic_id" = t."id"
            AND c_hot."status" = 'published'
            AND COALESCE(c_hot."published_at", c_hot."created_at") >= now() - interval '7 days'
        ))`,
    );
  }

  // 在 active 排序且未叠加筛选时提取置顶（全站<=3 + 分区<=3 合并去重并计入 35）
  let pinnedIds: string[] = [];
  if (params.sort === "active" && !activeTag && !params.unanswered && !params.participated) {
    const globalPinRes = await pool.query<{ id: string }>(
      `SELECT t."id"::text
       FROM "topics" t
       WHERE t."status" IN ('published', 'locked')
         AND t."pin_scope" = 'global'
         AND (t."pin_until" IS NULL OR t."pin_until" > now())
       ORDER BY t."last_bump_at" DESC NULLS LAST, t."id" DESC
       LIMIT $1`,
      [MAX_GLOBAL_PINS],
    );
    const catPinIds: string[] = [];
    if (activeCategory) {
      const catPinRes = await pool.query<{ id: string }>(
        `SELECT t."id"::text
         FROM "topics" t
         WHERE t."status" IN ('published', 'locked')
           AND t."category_id" = $1
           AND t."pin_scope" = 'category'
           AND (t."pin_until" IS NULL OR t."pin_until" > now())
         ORDER BY t."last_bump_at" DESC NULLS LAST, t."id" DESC
         LIMIT $2`,
        [activeCategory.id, MAX_CATEGORY_PINS],
      );
      for (const row of catPinRes.rows) catPinIds.push(row.id);
    }
    pinnedIds = mergePinnedIds(
      globalPinRes.rows.map((r) => r.id),
      catPinIds,
    );
  }

  const baseWhereSql = baseWhere.join(" AND ");

  // 统计总量（包含置顶与非置顶，确保分页数精确一致）
  let total = 0;
  if (pinnedIds.length > 0) {
    const nonPinWhere = `${baseWhereSql} AND NOT (t."id" = ANY($${baseValues.length + 1}::bigint[]))`;
    const nonPinCountRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "topics" t WHERE ${nonPinWhere}`,
      [...baseValues, pinnedIds],
    );
    total = pinnedIds.length + Number(nonPinCountRes.rows[0]?.count ?? "0");
  } else {
    const countRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "topics" t WHERE ${baseWhereSql}`,
      baseValues,
    );
    total = Number(countRes.rows[0]?.count ?? "0");
  }

  const totalPages = Math.max(1, Math.ceil(total / TOPIC_PAGE_SIZE));

  // 空集合第 1 页返回 200；超过末页返回 404 + 末页入口
  if (params.page > totalPages) {
    return {
      ...baseEmpty,
      kind: "out_of_range",
      page: params.page,
      total,
      totalPages,
      announcement,
      activeCategory,
      categoryModerators,
      activeTag,
      viewerFollowing,
    };
  }

  const selectCols = `
    t."id"::text,
    t."title",
    t."category_id"::text,
    c."name" AS category_name,
    c."slug" AS category_slug,
    c."color" AS category_color,
    t."author_id"::text,
    u."display_name" AS author_name,
    u."username" AS author_username,
    ga."level" AS author_level,
    ga."show_level" AS author_show_level,
    t."reply_count"::text,
    t."last_visible_floor"::text,
    t."last_bump_at",
    t."published_at",
    t."created_at",
    t."pin_scope",
    t."pin_until",
    t."featured",
    t."locked",
    t."ai_assisted",
    t."kind",
    t."accepted_id"::text
  `;

  const joinSql = `
    INNER JOIN "categories" c ON c."id" = t."category_id"
    INNER JOIN "users" u ON u."id" = t."author_id"
    LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
  `;

  const rawRows: RawTopicRow[] = [];

  if (pinnedIds.length > 0) {
    const startIdx = (params.page - 1) * TOPIC_PAGE_SIZE;
    if (params.page === 1) {
      // 按 mergePinnedIds 顺序先放置顶
      const pinRes = await pool.query<RawTopicRow>(
        `SELECT ${selectCols}
         FROM "topics" t
         ${joinSql}
         WHERE t."id" = ANY($1::bigint[])`,
        [pinnedIds],
      );
      const pinOrder = new Map(pinnedIds.map((id, i) => [id, i]));
      pinRes.rows.sort((a, b) => (pinOrder.get(a.id) ?? 99) - (pinOrder.get(b.id) ?? 99));
      rawRows.push(...pinRes.rows);
    }

    const remainingLimit = TOPIC_PAGE_SIZE - rawRows.length;
    if (remainingLimit > 0) {
      const nonPinOffset = Math.max(0, startIdx - pinnedIds.length);
      const nonPinValues = [...baseValues, pinnedIds, remainingLimit, nonPinOffset];
      const nonPinRes = await pool.query<RawTopicRow>(
        `SELECT ${selectCols}
         FROM "topics" t
         ${joinSql}
         WHERE ${baseWhereSql}
           AND NOT (t."id" = ANY($${baseValues.length + 1}::bigint[]))
         ORDER BY t."last_bump_at" DESC NULLS LAST, t."id" DESC
         LIMIT $${baseValues.length + 2} OFFSET $${baseValues.length + 3}`,
        nonPinValues,
      );
      rawRows.push(...nonPinRes.rows);
    }
  } else {
    const offset = (params.page - 1) * TOPIC_PAGE_SIZE;
    if (params.sort === "hot") {
      // 热门公式：2 × 独立回复者数 + 赞数 + 3 × 打赏人数（近 7 日公开内容）
      const hotRes = await pool.query<RawTopicRow>(
        `SELECT ${selectCols},
           (
             2 * COALESCE((
               SELECT COUNT(DISTINCT ch."author_id")
               FROM "comments" ch
               WHERE ch."topic_id" = t."id"
                 AND ch."status" = 'published'
                 AND COALESCE(ch."published_at", ch."created_at") >= now() - interval '7 days'
             ), 0)
             + t."likes"
             + 3 * t."awards"
           ) AS hot_rank
         FROM "topics" t
         ${joinSql}
         WHERE ${baseWhereSql}
         ORDER BY hot_rank DESC, t."last_bump_at" DESC NULLS LAST, t."id" DESC
         LIMIT $${baseValues.length + 1} OFFSET $${baseValues.length + 2}`,
        [...baseValues, TOPIC_PAGE_SIZE, offset],
      );
      rawRows.push(...hotRes.rows);
    } else if (params.sort === "latest") {
      const latestRes = await pool.query<RawTopicRow>(
        `SELECT ${selectCols}
         FROM "topics" t
         ${joinSql}
         WHERE ${baseWhereSql}
         ORDER BY COALESCE(t."published_at", t."created_at") DESC, t."id" DESC
         LIMIT $${baseValues.length + 1} OFFSET $${baseValues.length + 2}`,
        [...baseValues, TOPIC_PAGE_SIZE, offset],
      );
      rawRows.push(...latestRes.rows);
    } else {
      const normRes = await pool.query<RawTopicRow>(
        `SELECT ${selectCols}
         FROM "topics" t
         ${joinSql}
         WHERE ${baseWhereSql}
         ORDER BY t."last_bump_at" DESC NULLS LAST, t."id" DESC
         LIMIT $${baseValues.length + 1} OFFSET $${baseValues.length + 2}`,
        [...baseValues, TOPIC_PAGE_SIZE, offset],
      );
      rawRows.push(...normRes.rows);
    }
  }

  const items = await hydrateTopicRows(rawRows, now, params.timezone, params.viewerId);

  return {
    kind: "ok",
    page: params.page,
    pageSize: TOPIC_PAGE_SIZE,
    total,
    totalPages,
    sort: params.sort,
    items,
    categories,
    popularTags,
    announcement,
    activeCategory,
    categoryModerators,
    activeTag,
    viewerFollowing,
    unanswered: Boolean(params.unanswered),
    participated: Boolean(params.participated),
  };
}

/**
 * 主题详情页完整 ViewModel（纯 PG 读取，支持 only_op 与固定楼号分页）。
 */
export async function getTopicDetailView(params: {
  topicId: string;
  page: number;
  onlyOp: boolean;
  viewerId?: string | null;
  viewerRole?: string | null;
  timezone?: string;
}): Promise<
  | { kind: "ok"; data: TopicDetailViewModel }
  | { kind: "out_of_range"; lastPage: number; topicTitle: string }
  | { kind: "not_found" }
> {
  if (!/^[1-9][0-9]*$/.test(params.topicId)) {
    return { kind: "not_found" };
  }

  const pool = getAppPool();
  const now = new Date();

  const topicRes = await pool.query<{
    id: string;
    category_id: string;
    author_id: string;
    title: string;
    body_md: string;
    body_html: string;
    toc: unknown;
    kind: string;
    status: string;
    version: string;
    locked: boolean;
    featured: boolean;
    pin_scope: string | null;
    pin_until: Date | null;
    ai_assisted: boolean;
    accepted_id: string | null;
    recommended_id: string | null;
    last_floor: string;
    reply_count: string;
    last_visible_floor: string | null;
    likes: string;
    dislikes: string;
    awards: string;
    created_at: Date;
    updated_at: Date;
    cat_slug: string;
    cat_name: string;
    cat_desc: string;
    cat_icon: string;
    cat_color: string;
    cat_pos: number;
    cat_is_qa: boolean;
    cat_status: string;
    au_username: string;
    au_display_name: string;
    au_bio: string | null;
    au_created_at: Date;
    au_level: number | null;
    au_show_level: boolean | null;
  }>(
    `SELECT
       t."id"::text,
       t."category_id"::text,
       t."author_id"::text,
       t."title",
       t."body_md",
       t."body_html",
       t."toc",
       t."kind",
       t."status",
       t."version"::text,
       t."locked",
       t."featured",
       t."pin_scope",
       t."pin_until",
       t."ai_assisted",
       t."accepted_id"::text,
       t."recommended_id"::text,
       t."last_floor"::text,
       t."reply_count"::text,
       t."last_visible_floor"::text,
       t."likes"::text,
       t."dislikes"::text,
       t."awards"::text,
       t."created_at",
       t."updated_at",
       c."slug" AS cat_slug,
       c."name" AS cat_name,
       c."description" AS cat_desc,
       c."icon" AS cat_icon,
       c."color" AS cat_color,
       c."position" AS cat_pos,
       c."is_qa" AS cat_is_qa,
       c."status" AS cat_status,
       u."username" AS au_username,
       u."display_name" AS au_display_name,
       u."bio" AS au_bio,
       u."created_at" AS au_created_at,
       ga."level" AS au_level,
       ga."show_level" AS au_show_level
     FROM "topics" t
     INNER JOIN "categories" c ON c."id" = t."category_id"
     INNER JOIN "users" u ON u."id" = t."author_id"
     LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
     WHERE t."id" = $1`,
    [params.topicId],
  );

  const t = topicRes.rows[0];
  if (!t) return { kind: "not_found" };

  // 隐藏/移除/删除统一 404；待审仅作者可见提示
  const isPublic = t.status === "published" || t.status === "locked";
  const viewerIsOp = Boolean(params.viewerId && params.viewerId === t.author_id);
  if (!isPublic && !(t.status === "pending_review" && viewerIsOp)) {
    return { kind: "not_found" };
  }

  const lastFloor = Number(t.last_floor);
  const totalPages = Math.max(1, Math.ceil(lastFloor / COMMENT_PAGE_SIZE));
  if (params.page > totalPages) {
    return {
      kind: "out_of_range",
      lastPage: totalPages,
      topicTitle: t.title,
    };
  }

  const { start: floorStart, end: floorEnd } = pageFloorRange(
    params.page,
    COMMENT_PAGE_SIZE,
  );

  // 查询分类活跃版主集合、标签、当前楼层区间回复
  const [modsRes, tagsRes, floorRowsRes] = await Promise.all([
    pool.query<{ user_id: string; permissions: unknown }>(
      `SELECT "user_id"::text, "permissions"
       FROM "moderator_scopes"
       WHERE "category_id" = $1
         AND "state" = 'active'
         AND "starts_at" <= now()
         AND "ends_at" > now()`,
      [t.category_id],
    ),
    pool.query<{ id: string; slug: string; name: string }>(
      `SELECT tg."id"::text, tg."slug", tg."name"
       FROM "topic_tags" tt
       INNER JOIN "tags" tg ON tg."id" = tt."tag_id"
       WHERE tt."topic_id" = $1 AND tg."status" = 'active'
       ORDER BY tt."id" ASC`,
      [t.id],
    ),
    pool.query<{
      id: string;
      version: string;
      floor: string;
      parent_id: string | null;
      parent_floor: string | null;
      author_id: string;
      body_md: string;
      body_html: string;
      status: string;
      collapsed: boolean;
      demoted: boolean;
      ai_assisted: boolean;
      activity_phrase: boolean;
      likes: string;
      dislikes: string;
      awards: string;
      hot_score: string;
      created_at: Date;
      u_username: string;
      u_display_name: string;
      u_bio: string | null;
      u_created_at: Date;
      ga_level: number | null;
      ga_show_level: boolean | null;
    }>(
      `SELECT
         cm."id"::text,
         cm."version"::text,
         cm."floor"::text,
         cm."parent_id"::text,
         pc."floor"::text AS parent_floor,
         cm."author_id"::text,
         cm."body_md",
         cm."body_html",
         cm."status",
         cm."collapsed",
         cm."demoted",
         cm."ai_assisted",
         cm."activity_phrase",
         cm."likes"::text,
         cm."dislikes"::text,
         cm."awards"::text,
         cm."hot_score"::text,
         cm."created_at",
         u."username" AS u_username,
         u."display_name" AS u_display_name,
         u."bio" AS u_bio,
         u."created_at" AS u_created_at,
         ga."level" AS ga_level,
         ga."show_level" AS ga_show_level
       FROM "comments" cm
       LEFT JOIN "comments" pc ON pc."id" = cm."parent_id"
       INNER JOIN "users" u ON u."id" = cm."author_id"
       LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
       WHERE cm."topic_id" = $1
         AND cm."floor" IS NOT NULL
         AND cm."floor" BETWEEN $2 AND $3
         ${params.onlyOp ? `AND cm."author_id" = $4 AND cm."status" = 'published'` : ""}
       ORDER BY cm."floor" ASC`,
      params.onlyOp ? [t.id, floorStart, floorEnd, t.author_id] : [t.id, floorStart, floorEnd],
    ),
  ]);

  const activeModIds = new Set<string>();
  let viewerCanResolveQa = viewerIsOp && t.kind === "qa";
  let viewerIsMod = false;
  for (const m of modsRes.rows) {
    activeModIds.add(m.user_id);
    if (params.viewerId && m.user_id === params.viewerId) {
      viewerIsMod = true;
      if (
        Array.isArray(m.permissions) &&
        m.permissions.includes("resolve") &&
        t.kind === "qa"
      ) {
        viewerCanResolveQa = true;
      }
    }
  }
  if (
    params.viewerRole === "admin" ||
    params.viewerRole === "owner"
  ) {
    if (t.kind === "qa") viewerCanResolveQa = true;
  }

  // only_op=1 时计算上下有楼主发言的页码
  let prevOpPage: number | null = null;
  let nextOpPage: number | null = null;
  if (params.onlyOp) {
    const [prevRes, nextRes] = await Promise.all([
      pool.query<{ floor: string }>(
        `SELECT MAX("floor")::text AS floor
         FROM "comments"
         WHERE "topic_id" = $1 AND "author_id" = $2 AND "status" = 'published' AND "floor" < $3`,
        [t.id, t.author_id, floorStart],
      ),
      pool.query<{ floor: string }>(
        `SELECT MIN("floor")::text AS floor
         FROM "comments"
         WHERE "topic_id" = $1 AND "author_id" = $2 AND "status" = 'published' AND "floor" > $3`,
        [t.id, t.author_id, floorEnd],
      ),
    ]);
    if (prevRes.rows[0]?.floor) {
      prevOpPage = floorToPage(Number(prevRes.rows[0].floor));
    }
    if (nextRes.rows[0]?.floor) {
      nextOpPage = floorToPage(Number(nextRes.rows[0].floor));
    }
  }

  // 第 1 页前置摘要（only_op=1 时关闭！按 采纳 → 推荐 → 热评>=5）
  const summaries: FloorSummaryCard[] = [];
  if (params.page === 1 && !params.onlyOp) {
    const excludedIds: string[] = [];

    const loadSummaryById = async (
      commentId: string,
      kind: "accepted" | "recommended",
    ) => {
      const sRes = await pool.query<{
        id: string;
        floor: string;
        author_id: string;
        body_md: string;
        likes: string;
        awards: string;
        hot_score: string;
        username: string;
        display_name: string;
      }>(
        `SELECT cm."id"::text, cm."floor"::text, cm."author_id"::text, cm."body_md",
                cm."likes"::text, cm."awards"::text, cm."hot_score"::text,
                u."username", u."display_name"
         FROM "comments" cm
         INNER JOIN "users" u ON u."id" = cm."author_id"
         WHERE cm."id" = $1
           AND cm."topic_id" = $2
           AND cm."status" = 'published'
           AND NOT cm."collapsed"
           AND NOT cm."demoted"
           AND NOT cm."activity_phrase"
           AND cm."floor" IS NOT NULL`,
        [commentId, t.id],
      );
      const row = sRes.rows[0];
      if (!row) return;
      const fl = Number(row.floor);
      excludedIds.push(row.id);
      summaries.push({
        kind,
        commentId: row.id,
        floor: fl,
        targetPage: floorToPage(fl),
        authorName: row.display_name,
        authorUsername: row.username,
        isOp: row.author_id === t.author_id,
        isMod: activeModIds.has(row.author_id),
        excerpt: stripToPlainExcerpt(row.body_md, 160),
        likes: Number(row.likes),
        awards: Number(row.awards),
        hotScore: Number(row.hot_score),
      });
    };

    if (t.accepted_id) {
      await loadSummaryById(t.accepted_id, "accepted");
    }
    if (t.recommended_id && !excludedIds.includes(t.recommended_id)) {
      await loadSummaryById(t.recommended_id, "recommended");
    }

    const hotRes = await pool.query<{
      id: string;
      floor: string;
      author_id: string;
      body_md: string;
      likes: string;
      awards: string;
      hot_score: string;
      username: string;
      display_name: string;
    }>(
      `SELECT cm."id"::text, cm."floor"::text, cm."author_id"::text, cm."body_md",
              cm."likes"::text, cm."awards"::text, cm."hot_score"::text,
              u."username", u."display_name"
       FROM "comments" cm
       INNER JOIN "users" u ON u."id" = cm."author_id"
       WHERE cm."topic_id" = $1
         AND cm."status" = 'published'
         AND NOT cm."collapsed"
         AND NOT cm."demoted"
         AND NOT cm."activity_phrase"
         AND cm."floor" IS NOT NULL
         AND cm."hot_score" >= $2
         ${excludedIds.length > 0 ? `AND NOT (cm."id" = ANY($3::bigint[]))` : ""}
       ORDER BY cm."hot_score" DESC, cm."floor" ASC
       LIMIT ${HOT_COMMENT_LIMIT}`,
      excludedIds.length > 0
        ? [t.id, HOT_COMMENT_THRESHOLD, excludedIds]
        : [t.id, HOT_COMMENT_THRESHOLD],
    );
    for (const row of hotRes.rows) {
      const fl = Number(row.floor);
      summaries.push({
        kind: "hot",
        commentId: row.id,
        floor: fl,
        targetPage: floorToPage(fl),
        authorName: row.display_name,
        authorUsername: row.username,
        isOp: row.author_id === t.author_id,
        isMod: activeModIds.has(row.author_id),
        excerpt: stripToPlainExcerpt(row.body_md, 140),
        likes: Number(row.likes),
        awards: Number(row.awards),
        hotScore: Number(row.hot_score),
      });
    }
  }

  // 查询当前查看者的投票、收藏、关注与打赏状态（仅私有时加载）
  const commentIds = floorRowsRes.rows
    .filter((r) => r.status === "published")
    .map((r) => r.id);
  const voteMap = new Map<string, "like" | "dislike">();
  const bookmarkSet = new Set<string>();
  const tippedSet = new Set<string>();
  let viewerFollowing = false;
  let viewerLastReadFloor = 0;

  if (params.viewerId) {
    const [vRes, bRes, fRes, tipRes, readRes] = await Promise.all([
      pool.query<{ kind: string; resource_id: string; value: "like" | "dislike" }>(
        `SELECT "kind", "resource_id"::text, "value"
         FROM "votes"
         WHERE "user_id" = $1
           AND (
             ("kind" = 'topic' AND "resource_id" = $2)
             ${commentIds.length > 0 ? `OR ("kind" = 'comment' AND "resource_id" = ANY($3::bigint[]))` : ""}
           )`,
        commentIds.length > 0
          ? [params.viewerId, t.id, commentIds]
          : [params.viewerId, t.id],
      ),
      pool.query<{ kind: string; resource_id: string }>(
        `SELECT "kind", "resource_id"::text
         FROM "bookmarks"
         WHERE "user_id" = $1
           AND (
             ("kind" = 'topic' AND "resource_id" = $2)
             ${commentIds.length > 0 ? `OR ("kind" = 'comment' AND "resource_id" = ANY($3::bigint[]))` : ""}
           )`,
        commentIds.length > 0
          ? [params.viewerId, t.id, commentIds]
          : [params.viewerId, t.id],
      ),
      pool.query(
        `SELECT 1 FROM "follows"
         WHERE "user_id" = $1 AND "kind" = 'topic' AND "resource_id" = $2
         LIMIT 1`,
        [params.viewerId, t.id],
      ),
      pool.query<{ resource_id: string }>(
        `SELECT tr."resource_id"::text
         FROM "transfers" tr
         INNER JOIN "wallets" w ON w."id" = tr."from_id"
         WHERE w."user_id" = $1
           AND tr."kind" = 'tip'
           AND tr."resource_id" = ANY($2::bigint[])`,
        [params.viewerId, [t.id, ...commentIds]],
      ),
      pool
        .query<{ last_read_floor: string }>(
          `SELECT "last_read_floor"::text
           FROM "topic_read_states"
           WHERE "user_id" = $1 AND "topic_id" = $2
           LIMIT 1`,
          [params.viewerId, t.id],
        )
        .catch(() => ({ rows: [] as Array<{ last_read_floor: string }> })),
    ]);

    for (const v of vRes.rows) {
      voteMap.set(`${v.kind}:${v.resource_id}`, v.value);
    }
    for (const b of bRes.rows) {
      bookmarkSet.add(`${b.kind}:${b.resource_id}`);
    }
    viewerFollowing = fRes.rows.length > 0;
    for (const tr of tipRes.rows) {
      tippedSet.add(tr.resource_id);
    }
    if (readRes.rows[0]) {
      viewerLastReadFloor = Number(readRes.rows[0].last_read_floor);
    }
  }

  const floors: FloorEntry[] = floorRowsRes.rows.map((r) => {
    const floorNum = Number(r.floor);
    if (r.status !== "published") {
      return {
        available: false,
        floor: floorNum,
        status: r.status,
        placeholder: "此回复已移除",
      };
    }

    const author: AuthorBadgeInfo = {
      id: r.author_id,
      username: r.u_username,
      displayName: r.u_display_name,
      bio: r.u_bio,
      level: r.ga_level ?? 1,
      levelName: null,
      showLevel: Boolean(r.ga_show_level),
      joinedAt: formatAbsoluteTime(r.u_created_at, params.timezone),
      isOp: r.author_id === t.author_id,
      isMod: activeModIds.has(r.author_id),
      modScopeLabel: activeModIds.has(r.author_id) ? t.cat_name : null,
    };

    const item: FloorCommentItem = {
      available: true,
      id: r.id,
      version: Number(r.version),
      floor: floorNum,
      parentId: r.parent_id,
      parentFloor: r.parent_floor ? Number(r.parent_floor) : null,
      bodyHtml: r.body_html,
      bodyMd: r.body_md,
      author,
      createdAtIso: r.created_at.toISOString(),
      createdAtLabel: formatRelativeTime(r.created_at, now, params.timezone),
      createdAtAbs: formatAbsoluteTime(r.created_at, params.timezone),
      aiAssisted: r.ai_assisted,
      activityPhrase: r.activity_phrase,
      collapsed: r.collapsed,
      demoted: r.demoted,
      likes: Number(r.likes),
      dislikes: Number(r.dislikes),
      awards: Number(r.awards),
      hotScore: Number(r.hot_score),
      isAccepted: t.accepted_id === r.id,
      isRecommended: t.recommended_id === r.id,
      viewerVote: voteMap.get(`comment:${r.id}`) ?? "none",
      viewerBookmarked: bookmarkSet.has(`comment:${r.id}`),
      viewerTipped: tippedSet.has(r.id),
    };
    return item;
  });

  const isPinned =
    (t.pin_scope === "global" || t.pin_scope === "category") &&
    (t.pin_until === null || t.pin_until.getTime() > now.getTime());

  const opAuthor: AuthorBadgeInfo = {
    id: t.author_id,
    username: t.au_username,
    displayName: t.au_display_name,
    bio: t.au_bio,
    level: t.au_level ?? 1,
    levelName: null,
    showLevel: Boolean(t.au_show_level),
    joinedAt: formatAbsoluteTime(t.au_created_at, params.timezone),
    isOp: true,
    isMod: activeModIds.has(t.author_id),
    modScopeLabel: activeModIds.has(t.author_id) ? t.cat_name : null,
  };

  const replyCount = Number(t.reply_count);
  const edited = t.updated_at.getTime() - t.created_at.getTime() > 5000;

  // 批量按当前查看者权限与来源修订实时解析主楼与本页回复中的系统代码引用（零 N+1）
  const rawHtmlBatch: string[] = [t.body_html];
  const publishedFloorIndices: number[] = [];
  for (let i = 0; i < floors.length; i += 1) {
    const entry = floors[i]!;
    if (entry.available) {
      publishedFloorIndices.push(i);
      rawHtmlBatch.push(entry.bodyHtml);
    }
  }
  const hydratedBatch = await hydrateCodeCitationsBatch(rawHtmlBatch, {
    topicId: t.id,
    viewerId: params.viewerId ?? null,
    viewerRole: params.viewerRole ?? null,
  });
  const hydratedTopicBodyHtml = hydratedBatch[0] ?? t.body_html;
  for (let k = 0; k < publishedFloorIndices.length; k += 1) {
    const floorIdx = publishedFloorIndices[k]!;
    const floorEntry = floors[floorIdx]!;
    if (floorEntry.available) {
      floorEntry.bodyHtml = hydratedBatch[k + 1] ?? floorEntry.bodyHtml;
    }
  }

  return {
    kind: "ok",
    data: {
      id: t.id,
      title: t.title,
      bodyHtml: hydratedTopicBodyHtml,
      bodyMd: t.body_md,
      toc: normalizeToc(t.toc),
      kind: t.kind,
      status: t.status,
      version: Number(t.version),
      category: {
        id: t.category_id,
        slug: t.cat_slug,
        name: t.cat_name,
        description: t.cat_desc,
        icon: t.cat_icon,
        color: t.cat_color,
        position: t.cat_pos,
        isQa: t.cat_is_qa,
        status: t.cat_status,
      },
      tags: tagsRes.rows,
      author: opAuthor,
      createdAtIso: t.created_at.toISOString(),
      createdAtLabel: formatRelativeTime(t.created_at, now, params.timezone),
      createdAtAbs: formatAbsoluteTime(t.created_at, params.timezone),
      updatedAtIso: t.updated_at.toISOString(),
      updatedAtAbs: formatAbsoluteTime(t.updated_at, params.timezone),
      edited,
      locked: t.locked || t.status === "locked",
      featured: t.featured,
      pinned: isPinned,
      aiAssisted: t.ai_assisted,
      acceptedId: t.accepted_id,
      recommendedId: t.recommended_id,
      replyCount,
      lastFloor,
      lastVisibleFloor: t.last_visible_floor ? Number(t.last_visible_floor) : null,
      likes: Number(t.likes),
      dislikes: Number(t.dislikes),
      awards: Number(t.awards),
      viewerVote: voteMap.get(`topic:${t.id}`) ?? "none",
      viewerBookmarked: bookmarkSet.has(`topic:${t.id}`),
      viewerFollowing,
      viewerTipped: tippedSet.has(t.id),
      viewerIsOp,
      viewerIsMod,
      viewerCanResolveQa,
      viewerCanEdit: viewerIsOp && !t.locked && !t.accepted_id,
      viewerCanWithdraw: viewerIsOp && replyCount === 0,
      viewerLastReadFloor,
      page: params.page,
      pageSize: COMMENT_PAGE_SIZE,
      totalPages,
      onlyOp: params.onlyOp,
      prevOpPage,
      nextOpPage,
      floorStart,
      floorEnd,
      summaries,
      floors,
    },
  };
}

/**
 * 实时定位回复所在页码、楼层与修订版本（用于跨页代码引用 ?cite=c-{commentId}-...）。
 * - 实时核验分类启用、主题可见、回复已公开且有楼号、未删/未隐藏、未在 onlyOp 模式下被过滤、且未被 viewer 屏蔽
 * - 任意不可见或无权场景统一返回 { status: "unavailable" }，绝不泄露原文或作者信息
 */
export async function locateCommentPage(params: {
  topicId: string;
  commentId: string;
  onlyOp?: boolean;
  viewerId?: string | null;
  viewerRole?: string | null;
  pageSize?: number;
}): Promise<LocateCommentPageResult> {
  if (
    !/^[1-9][0-9]{0,19}$/.test(params.topicId) ||
    !/^[1-9][0-9]{0,19}$/.test(params.commentId)
  ) {
    return { status: "unavailable" };
  }

  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    topic_id: string;
    author_id: string;
    floor: string | null;
    status: string;
    version: string;
    topic_author_id: string;
    topic_status: string;
    cat_status: string;
  }>(
    `SELECT
       cm."id"::text,
       cm."topic_id"::text,
       cm."author_id"::text,
       cm."floor"::text,
       cm."status",
       cm."version"::text,
       t."author_id"::text AS topic_author_id,
       t."status" AS topic_status,
       c."status" AS cat_status
     FROM "comments" cm
     INNER JOIN "topics" t ON t."id" = cm."topic_id"
     INNER JOIN "categories" c ON c."id" = t."category_id"
     WHERE cm."id" = $1 AND cm."topic_id" = $2
     LIMIT 1`,
    [params.commentId, params.topicId],
  );

  const row = res.rows[0];
  if (!row) {
    return { status: "unavailable" };
  }

  const isTopicVisible =
    row.cat_status === "active" &&
    (row.topic_status === "published" ||
      row.topic_status === "locked" ||
      (row.topic_status === "pending_review" &&
        Boolean(params.viewerId && params.viewerId === row.topic_author_id)));

  if (!isTopicVisible) {
    return { status: "unavailable" };
  }

  // 仅已公开且已分配楼号的回复允许定位（已删/已撤回/隐藏/待审统一不可用）
  if (row.status !== "published" || row.floor === null) {
    return { status: "unavailable" };
  }

  // 只看楼主模式下，非楼主回复不可见
  if (params.onlyOp && row.author_id !== row.topic_author_id) {
    return { status: "unavailable" };
  }

  // 核验当前查看者与回复作者的屏蔽关系（被查看者屏蔽的内容不予定位）
  if (params.viewerId && params.viewerId !== row.author_id) {
    const blockRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM "blocks"
         WHERE "user_id" = $1 AND "blocked_id" = $2
       ) AS "exists"`,
      [params.viewerId, row.author_id],
    );
    if (blockRes.rows[0]?.exists) {
      return { status: "unavailable" };
    }
  }

  const floor = Number(row.floor);
  const version = Number(row.version);
  if (!Number.isSafeInteger(floor) || floor < 1 || !Number.isSafeInteger(version) || version < 1) {
    return { status: "unavailable" };
  }

  const effectivePageSize =
    typeof params.pageSize === "number" &&
    Number.isFinite(params.pageSize) &&
    params.pageSize >= 1
      ? Math.trunc(params.pageSize)
      : COMMENT_PAGE_SIZE;

  return {
    status: "ok",
    page: floorToPage(floor, effectivePageSize),
    floor,
    version,
  };
}

/**
 * 编辑页读取本人主题（仅作者且未删除）。
 */
export async function getTopicForEdit(
  topicId: string,
  userId: string,
): Promise<{
  id: string;
  title: string;
  bodyMd: string;
  categoryId: string;
  tagIds: string[];
  aiAssisted: boolean;
  version: number;
  status: string;
  locked: boolean;
  acceptedId: string | null;
  createdAtIso: string;
} | null> {
  if (!/^[1-9][0-9]*$/.test(topicId)) return null;
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    author_id: string;
    title: string;
    body_md: string;
    category_id: string;
    ai_assisted: boolean;
    version: string;
    status: string;
    locked: boolean;
    accepted_id: string | null;
    created_at: Date;
  }>(
    `SELECT "id"::text, "author_id"::text, "title", "body_md", "category_id"::text,
            "ai_assisted", "version"::text, "status", "locked", "accepted_id"::text, "created_at"
     FROM "topics"
     WHERE "id" = $1`,
    [topicId],
  );
  const row = res.rows[0];
  if (!row || row.author_id !== userId || row.status === "deleted") return null;

  const tagRes = await pool.query<{ tag_id: string }>(
    `SELECT "tag_id"::text FROM "topic_tags" WHERE "topic_id" = $1 ORDER BY "id" ASC`,
    [topicId],
  );

  return {
    id: row.id,
    title: row.title,
    bodyMd: row.body_md,
    categoryId: row.category_id,
    tagIds: tagRes.rows.map((r) => r.tag_id),
    aiAssisted: row.ai_assisted,
    version: Number(row.version),
    status: row.status,
    locked: row.locked,
    acceptedId: row.accepted_id,
    createdAtIso: row.created_at.toISOString(),
  };
}

/**
 * 按用户与场景读取单个未过期草稿（/new 与 /t/[id]/edit SSR 回填）。
 */
export async function getDraftByContext(
  userId: string,
  context: string,
): Promise<{
  id: string;
  version: number;
  title: string;
  body: string;
  categoryId: string | null;
  tagIds: string[];
  assetIds: string[];
  aiAssisted: boolean;
  publishMode: "discussion" | "work";
  workDraft: TopicWorkDraftPartial | null;
} | null> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    version: string;
    payload: unknown;
  }>(
    `SELECT "id"::text, "version"::text, "payload"
     FROM "drafts"
     WHERE "user_id" = $1 AND "context" = $2 AND "expires_at" > now()
     LIMIT 1`,
    [userId, context],
  );
  const row = res.rows[0];
  if (!row) return null;
  const obj =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};
  const publishMode: "discussion" | "work" =
    obj.publishMode === "work" ? "work" : "discussion";
  const parsedWorkDraft =
    obj.workDraft && typeof obj.workDraft === "object"
      ? TopicWorkDraftPartialSchema.safeParse(obj.workDraft)
      : null;
  return {
    id: row.id,
    version: Number(row.version),
    title: typeof obj.title === "string" ? obj.title : "",
    body: typeof obj.body === "string" ? obj.body : "",
    categoryId: typeof obj.categoryId === "string" ? obj.categoryId : null,
    tagIds: Array.isArray(obj.tagIds)
      ? obj.tagIds.filter((v): v is string => typeof v === "string").slice(0, 3)
      : [],
    assetIds: Array.isArray(obj.assetIds)
      ? obj.assetIds.filter((v): v is string => typeof v === "string")
      : [],
    aiAssisted: Boolean(obj.aiAssisted),
    publishMode,
    workDraft: parsedWorkDraft?.success ? parsedWorkDraft.data : null,
  };
}

/**
 * 读取本人未过期草稿列表（/drafts SSR）。
 */
export async function listMyDrafts(userId: string): Promise<DraftListItem[]> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    context: string;
    version: string;
    payload: unknown;
    updated_at: Date;
    expires_at: Date;
  }>(
    `SELECT "id"::text, "context", "version"::text, "payload", "updated_at", "expires_at"
     FROM "drafts"
     WHERE "user_id" = $1 AND "expires_at" > now()
     ORDER BY "updated_at" DESC, "id" DESC
     LIMIT 50`,
    [userId],
  );

  return res.rows.map((r) => {
    const obj =
      r.payload && typeof r.payload === "object" && !Array.isArray(r.payload)
        ? (r.payload as Record<string, unknown>)
        : {};
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "未命名草稿";
    const body = typeof obj.body === "string" ? obj.body : "";
    return {
      id: r.id,
      context: r.context,
      version: Number(r.version),
      title,
      excerpt: stripToPlainExcerpt(body, 120),
      categoryId: typeof obj.categoryId === "string" ? obj.categoryId : null,
      updatedAtIso: r.updated_at.toISOString(),
      expiresAtIso: r.expires_at.toISOString(),
    };
  });
}
