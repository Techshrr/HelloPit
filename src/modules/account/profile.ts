import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { assertIfMatch } from "@/lib/http/security";
import type { ProfilePrefs } from "@/contracts/account";
import type { UserRole, UserStatus } from "@/contracts/auth";
import { maskEmail } from "@/modules/identity/oauth-common";

export const DEFAULT_MAIL_PREFS: Required<ProfilePrefs> = {
  reply: "off",
  mention: "off",
  accepted: "off",
  featured: "off",
  subscribed: "off",
  growth: "off",
  giveaway: "off",
  moderationUpdates: "off",
};

export function sanitizeMailPrefs(raw: unknown): Required<ProfilePrefs> {
  const out: Required<ProfilePrefs> = { ...DEFAULT_MAIL_PREFS };
  if (!raw || typeof raw !== "object") return out;
  const obj = raw as Record<string, unknown>;
  for (const key of ["reply", "mention", "accepted", "featured", "subscribed"] as const) {
    const val = obj[key];
    if (val === "off" || val === "instant" || val === "daily") {
      out[key] = val;
    }
  }
  for (const key of ["growth", "giveaway", "moderationUpdates"] as const) {
    const val = obj[key];
    if (val === "off" || val === "instant") {
      out[key] = val;
    }
  }
  return out;
}

export interface PublicBadgeChip {
  slug: string;
  name: string;
  icon: string;
  color: string;
}

export interface PublicScopeChip {
  categoryId: string;
  categoryName: string;
  categorySlug: string;
}

export interface PublicTopicItem {
  id: string;
  title: string;
  categoryName: string;
  categorySlug: string;
  replyCount: number;
  likes: number;
  publishedAt: string | null;
}

export interface PublicCommentItem {
  id: string;
  topicId: string;
  topicTitle: string;
  floor: number | null;
  excerpt: string;
  publishedAt: string | null;
}

export interface PublicWorkItem {
  id: string;
  topicId: string;
  title: string;
  kind: string;
  delivery: string;
  versionLabel: string;
  tagline: string;
  publishedAt: string | null;
  likes: number;
  replyCount: number;
}

/**
 * 公开空间 DTO（严格白名单投影）：
 * 严禁包含 email、email_key、IP、邀请人、设备、会话、mail_prefs、password_hash 等私有字段。
 */
export interface PublicUserProfileResult {
  id: string;
  username: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  role: UserRole;
  badges: PublicBadgeChip[];
  growth?: {
    level: number;
    levelName: string;
    frame: string | null;
    signature: string | null;
    pinnedTopicIds: string[];
  };
  moderatedCategories: PublicScopeChip[];
  joinedAt: string;
  tab: "topics" | "comments" | "badges" | "giveaways" | "works";
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
  topics: PublicTopicItem[];
  comments: PublicCommentItem[];
  works?: PublicWorkItem[];
}

export async function getPublicUserProfile(params: {
  username: string;
  tab?: "topics" | "comments" | "badges" | "giveaways" | "works";
  page?: number;
  pageSize?: number;
  worksEnabled?: boolean;
}): Promise<PublicUserProfileResult> {
  const pool = getAppPool();
  const normalizedUsername = params.username.trim().toLowerCase();
  const tab = params.tab ?? "topics";
  const page = Math.max(1, Math.min(10_000, params.page ?? 1));
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  // 严格只 SELECT 公开列
  const userRes = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    bio: string | null;
    avatar_id: string | null;
    role: UserRole;
    status: UserStatus;
    created_at: Date;
  }>(
    `SELECT
       "id"::text,
       "username",
       "display_name",
       "bio",
       "avatar_id"::text,
       "role",
       "status",
       "created_at"
     FROM "users"
     WHERE lower("username") = $1`,
    [normalizedUsername],
  );
  const user = userRes.rows[0];
  if (!user || user.status === "erased" || user.status === "closing") {
    throw new AppError("NOT_FOUND", { message: "未找到该用户" });
  }

  // 查询公开徽章（最多 12 枚，未回收）
  const badgeRes = await pool.query<{
    slug: string;
    name: string;
    icon: string;
    color: string;
  }>(
    `SELECT b."slug", b."name", b."icon", b."color"
     FROM "user_badges" ub
     INNER JOIN "badges" b ON b."id" = ub."badge_id"
     WHERE ub."user_id" = $1 AND ub."revoked_at" IS NULL
     ORDER BY b."priority" DESC, ub."granted_at" DESC
     LIMIT 12`,
    [user.id],
  );

  // 查询当前生效的版主辖区
  const scopeRes = await pool.query<{
    category_id: string;
    category_name: string;
    category_slug: string;
  }>(
    `SELECT
       ms."category_id"::text,
       c."name" AS category_name,
       c."slug" AS category_slug
     FROM "moderator_scopes" ms
     INNER JOIN "categories" c ON c."id" = ms."category_id"
     WHERE ms."user_id" = $1
       AND ms."state" = 'active'
       AND ms."starts_at" <= now()
       AND ms."ends_at" > now()
     ORDER BY c."position" ASC
     LIMIT 20`,
    [user.id],
  );

  // 查询成长公开信息（仅当 show_level = true 时对外展示）
  const growthRes = await pool.query<{
    level: number;
    show_level: boolean;
    frame: string | null;
    signature: string | null;
    pins: unknown;
    level_name: string | null;
  }>(
    `SELECT
       ga."level",
       ga."show_level",
       ga."frame",
       ga."signature",
       ga."pins",
       lr."name" AS level_name
     FROM "growth_accounts" ga
     LEFT JOIN "level_rules" lr
       ON lr."revision" = ga."rules_revision" AND lr."level" = ga."level"
     WHERE ga."user_id" = $1`,
    [user.id],
  );
  const gRow = growthRes.rows[0];
  const growth =
    gRow && gRow.show_level
      ? {
          level: gRow.level,
          levelName: gRow.level_name ?? `Lv.${gRow.level}`,
          frame: gRow.frame,
          signature: gRow.signature,
          pinnedTopicIds: Array.isArray(gRow.pins)
            ? gRow.pins.filter((p): p is string => typeof p === "string").slice(0, 5)
            : [],
        }
      : undefined;

  let topics: PublicTopicItem[] = [];
  let comments: PublicCommentItem[] = [];
  let works: PublicWorkItem[] = [];
  let hasMore = false;
  let total = badgeRes.rows.length;

  if (tab === "topics") {
    const [countRes, topicRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM "topics" t
         WHERE t."author_id" = $1 AND t."status" = 'published'`,
        [user.id],
      ),
      pool.query<{
        id: string;
        title: string;
        category_name: string;
        category_slug: string;
        reply_count: string;
        likes: string;
        published_at: Date | null;
      }>(
        `SELECT
           t."id"::text,
           t."title",
           c."name" AS category_name,
           c."slug" AS category_slug,
           t."reply_count"::text,
           t."likes"::text,
           t."published_at"
         FROM "topics" t
         INNER JOIN "categories" c ON c."id" = t."category_id"
         WHERE t."author_id" = $1 AND t."status" = 'published'
         ORDER BY t."published_at" DESC NULLS LAST, t."id" DESC
         LIMIT $2 OFFSET $3`,
        [user.id, pageSize, offset],
      ),
    ]);
    total = Number(countRes.rows[0]?.count ?? "0");
    hasMore = offset + topicRes.rows.length < total;
    topics = topicRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      categoryName: r.category_name,
      categorySlug: r.category_slug,
      replyCount: Number(r.reply_count),
      likes: Number(r.likes),
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
    }));
  } else if (tab === "comments") {
    const [countRes, commentRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM "comments" cm
         INNER JOIN "topics" t ON t."id" = cm."topic_id"
         WHERE cm."author_id" = $1
           AND cm."status" = 'published'
           AND t."status" = 'published'`,
        [user.id],
      ),
      pool.query<{
        id: string;
        topic_id: string;
        topic_title: string;
        floor: string | null;
        body_md: string;
        published_at: Date | null;
      }>(
        `SELECT
           cm."id"::text,
           cm."topic_id"::text,
           t."title" AS topic_title,
           cm."floor"::text,
           left(cm."body_md", 160) AS body_md,
           cm."published_at"
         FROM "comments" cm
         INNER JOIN "topics" t ON t."id" = cm."topic_id"
         WHERE cm."author_id" = $1
           AND cm."status" = 'published'
           AND t."status" = 'published'
         ORDER BY cm."published_at" DESC NULLS LAST, cm."id" DESC
         LIMIT $2 OFFSET $3`,
        [user.id, pageSize, offset],
      ),
    ]);
    total = Number(countRes.rows[0]?.count ?? "0");
    hasMore = offset + commentRes.rows.length < total;
    comments = commentRes.rows.map((r) => ({
      id: r.id,
      topicId: r.topic_id,
      topicTitle: r.topic_title,
      floor: r.floor ? Number(r.floor) : null,
      excerpt: r.body_md.replace(/\s+/g, " ").trim(),
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
    }));
  } else if (tab === "giveaways") {
    total = 0;
  } else if (tab === "works") {
    if (params.worksEnabled !== true) {
      total = 0;
      hasMore = false;
      works = [];
    } else {
      const [countRes, workRes] = await Promise.all([
        pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM "works" w
           INNER JOIN "topics" t ON t."id" = w."topic_id"
           INNER JOIN "work_versions" wv ON wv."id" = w."current_version_id"
           WHERE t."author_id" = $1
             AND t."status" = 'published'
             AND w."display_status" = 'published'
             AND w."current_version_id" IS NOT NULL
             AND wv."review_state" = 'approved'`,
          [user.id],
        ),
        pool.query<{
          id: string;
          topic_id: string;
          title: string;
          kind: string;
          delivery: string;
          version_label: string;
          tagline: string;
          published_at: Date | null;
          likes: string;
          reply_count: string;
        }>(
          `SELECT
             w."id"::text,
             w."topic_id"::text,
             t."title",
             w."kind",
             wv."delivery",
             wv."label" AS version_label,
             wv."tagline",
             COALESCE(wv."published_at", t."published_at") AS published_at,
             t."likes"::text,
             t."reply_count"::text
           FROM "works" w
           INNER JOIN "topics" t ON t."id" = w."topic_id"
           INNER JOIN "work_versions" wv ON wv."id" = w."current_version_id"
           WHERE t."author_id" = $1
             AND t."status" = 'published'
             AND w."display_status" = 'published'
             AND w."current_version_id" IS NOT NULL
             AND wv."review_state" = 'approved'
           ORDER BY COALESCE(wv."published_at", t."published_at") DESC NULLS LAST, w."id" DESC
           LIMIT $2 OFFSET $3`,
          [user.id, pageSize, offset],
        ),
      ]);
      total = Number(countRes.rows[0]?.count ?? "0");
      hasMore = offset + workRes.rows.length < total;
      works = workRes.rows.map((r) => ({
        id: r.id,
        topicId: r.topic_id,
        title: r.title,
        kind: r.kind,
        delivery: r.delivery,
        versionLabel: r.version_label,
        tagline: r.tagline,
        publishedAt: r.published_at ? r.published_at.toISOString() : null,
        likes: Number(r.likes),
        replyCount: Number(r.reply_count),
      }));
    }
  }

  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    bio: user.bio,
    avatarUrl: user.avatar_id ? `/api/uploads/${user.avatar_id}` : null,
    role: user.role,
    badges: badgeRes.rows,
    ...(growth ? { growth } : {}),
    moderatedCategories: scopeRes.rows.map((r) => ({
      categoryId: r.category_id,
      categoryName: r.category_name,
      categorySlug: r.category_slug,
    })),
    joinedAt: user.created_at.toISOString(),
    tab,
    page,
    pageSize,
    hasMore,
    total,
    topics,
    comments,
    ...(tab === "works" ? { works } : {}),
  };
}

export interface OwnProfileResult {
  id: string;
  username: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  avatarId: string | null;
  emailMasked: string;
  emailVerified: boolean;
  hasPassword: boolean;
  role: UserRole;
  status: UserStatus;
  mfaEnabled: boolean;
  prefs: Required<ProfilePrefs>;
  showLevel: boolean;
  joinRanking: boolean;
  signature: string | null;
  frame: string | null;
  pinnedTopicIds: string[];
  joinedAt: string;
  version: number;
}

export async function getOwnProfile(userId: string): Promise<OwnProfileResult> {
  const pool = getAppPool();
  const res = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    bio: string | null;
    avatar_id: string | null;
    email: string;
    verified_at: Date | null;
    password_hash: string | null;
    role: UserRole;
    status: UserStatus;
    mail_prefs: unknown;
    created_at: Date;
    version: string;
    mfa_enabled: boolean;
    show_level: boolean | null;
    join_ranking: boolean | null;
    signature: string | null;
    frame: string | null;
    pins: unknown;
  }>(
    `SELECT
       u."id"::text,
       u."username",
       u."display_name",
       u."bio",
       u."avatar_id"::text,
       u."email",
       u."verified_at",
       u."password_hash",
       u."role",
       u."status",
       u."mail_prefs",
       u."created_at",
       u."version"::text,
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled,
       ga."show_level",
       ga."join_ranking",
       ga."signature",
       ga."frame",
       ga."pins"
     FROM "users" u
     LEFT JOIN "growth_accounts" ga ON ga."user_id" = u."id"
     WHERE u."id" = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    avatarUrl: row.avatar_id ? `/api/uploads/${row.avatar_id}` : null,
    avatarId: row.avatar_id,
    emailMasked: maskEmail(row.email),
    emailVerified: Boolean(row.verified_at),
    hasPassword: Boolean(row.password_hash),
    role: row.role,
    status: row.status,
    mfaEnabled: Boolean(row.mfa_enabled),
    prefs: sanitizeMailPrefs(row.mail_prefs),
    showLevel: Boolean(row.show_level),
    joinRanking: Boolean(row.join_ranking),
    signature: row.signature,
    frame: row.frame,
    pinnedTopicIds: Array.isArray(row.pins)
      ? row.pins.filter((p): p is string => typeof p === "string").slice(0, 5)
      : [],
    joinedAt: row.created_at.toISOString(),
    version: Number(row.version),
  };
}

export interface UpdateOwnProfileInput {
  displayName?: string;
  bio?: string | null;
  avatarId?: string | null;
  prefs?: ProfilePrefs;
  signature?: string | null;
  pinnedTopicIds?: string[];
  frame?: string | null;
}

const DISALLOWED_DISPLAY_NAME_RE = /^(官方|管理员|系统|admin|root|moderator|support|system)$/i;

export async function updateOwnProfile(params: {
  userId: string;
  input: UpdateOwnProfileInput;
  ifMatchHeader?: string | null;
}): Promise<OwnProfileResult> {
  const { input } = params;
  if (input.displayName !== undefined && DISALLOWED_DISPLAY_NAME_RE.test(input.displayName.trim())) {
    throw new AppError("VALIDATION_ERROR", {
      message: "显示名不能冒充官方或系统身份",
      details: { field: "displayName" },
    });
  }

  const client = await getAppPool().connect();
  try {
    await client.query("BEGIN");

    const curRes = await client.query<{
      version: string;
      mail_prefs: unknown;
      display_name: string;
      bio: string | null;
      avatar_id: string | null;
    }>(
      `SELECT "version"::text, "mail_prefs", "display_name", "bio", "avatar_id"::text
       FROM "users"
       WHERE "id" = $1
       FOR UPDATE`,
      [params.userId],
    );
    const cur = curRes.rows[0];
    if (!cur) {
      throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
    }

    const currentVersion = Number(cur.version);
    if (params.ifMatchHeader !== undefined) {
      assertIfMatch(params.ifMatchHeader, currentVersion);
    }

    if (input.avatarId) {
      const assetRes = await client.query<{ owner_id: string; status: string }>(
        `SELECT "owner_id"::text, "status" FROM "assets" WHERE "id" = $1`,
        [input.avatarId],
      );
      const asset = assetRes.rows[0];
      if (!asset || asset.owner_id !== params.userId) {
        throw new AppError("FORBIDDEN", { message: "只能选择本人上传的头像图片" });
      }
    }

    const nextDisplayName = input.displayName ?? cur.display_name;
    const nextBio = input.bio !== undefined ? input.bio : cur.bio;
    const nextAvatarId = input.avatarId !== undefined ? input.avatarId : cur.avatar_id;
    const mergedPrefs = input.prefs
      ? { ...sanitizeMailPrefs(cur.mail_prefs), ...sanitizeMailPrefs({ ...sanitizeMailPrefs(cur.mail_prefs), ...input.prefs }) }
      : sanitizeMailPrefs(cur.mail_prefs);

    await client.query(
      `UPDATE "users"
       SET "display_name" = $2,
           "bio" = $3,
           "avatar_id" = $4,
           "mail_prefs" = $5::jsonb,
           "version" = "version" + 1,
           "updated_at" = now()
       WHERE "id" = $1`,
      [params.userId, nextDisplayName, nextBio, nextAvatarId, JSON.stringify(mergedPrefs)],
    );

    if (
      input.signature !== undefined ||
      input.pinnedTopicIds !== undefined ||
      input.frame !== undefined
    ) {
      const gRes = await client.query<{ id: string }>(
        `SELECT "id"::text FROM "growth_accounts" WHERE "user_id" = $1 FOR UPDATE`,
        [params.userId],
      );
      if (gRes.rows[0]) {
        const sets: string[] = [`"updated_at" = now()`];
        const vals: unknown[] = [params.userId];
        if (input.signature !== undefined) {
          vals.push(input.signature);
          sets.push(`"signature" = $${vals.length}`);
        }
        if (input.pinnedTopicIds !== undefined) {
          vals.push(JSON.stringify(input.pinnedTopicIds.slice(0, 5)));
          sets.push(`"pins" = $${vals.length}::jsonb`);
        }
        if (input.frame !== undefined) {
          vals.push(input.frame);
          sets.push(`"frame" = $${vals.length}`);
        }
        await client.query(
          `UPDATE "growth_accounts" SET ${sets.join(", ")} WHERE "user_id" = $1`,
          vals,
        );
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return getOwnProfile(params.userId);
}

export interface OwnInviteSummary {
  id: string;
  status: "active" | "used" | "revoked" | "expired";
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  createdAt: string;
}

export async function listOwnInvites(params: {
  userId: string;
  page?: number;
  pageSize?: number;
}): Promise<{ items: OwnInviteSummary[]; page: number; pageSize: number; hasMore: boolean; total: number }> {
  const pool = getAppPool();
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(50, params.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const [countRes, res] = await Promise.all([
    pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "invites"
       WHERE "creator_id" = $1`,
      [params.userId],
    ),
    pool.query<{
      id: string;
      status: string;
      max_uses: number;
      used_count: number;
      expires_at: Date;
      created_at: Date;
    }>(
      `SELECT "id"::text, "status", "max_uses", "used_count", "expires_at", "created_at"
       FROM "invites"
       WHERE "creator_id" = $1
       ORDER BY "created_at" DESC, "id" DESC
       LIMIT $2 OFFSET $3`,
      [params.userId, pageSize, offset],
    ),
  ]);
  const total = Number(countRes.rows[0]?.count ?? "0");
  const hasMore = offset + res.rows.length < total;
  const now = Date.now();
  const items: OwnInviteSummary[] = res.rows.map((r) => {
    let status: OwnInviteSummary["status"] = "active";
    if (r.status === "revoked") status = "revoked";
    else if (r.used_count >= r.max_uses || r.status === "used") status = "used";
    else if (r.expires_at.getTime() <= now || r.status === "expired") status = "expired";
    return {
      id: r.id,
      status,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at.toISOString(),
      createdAt: r.created_at.toISOString(),
    };
  });

  return { items, page, pageSize, hasMore, total };
}
