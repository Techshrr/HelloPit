import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "@/modules/identity/session";

export interface SandboxPolicy {
  sandboxDays: number;
  requiredLikes: number;
  sandboxTopicCooldownSeconds: number;
  sandboxReplyCooldownSeconds: number;
  sandboxDailyReplies: number;
  normalTopicCooldownSeconds: number;
  normalReplyCooldownSeconds: number;
}

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = {
  sandboxDays: 7,
  requiredLikes: 3,
  sandboxTopicCooldownSeconds: 30 * 60, // 30 分钟
  sandboxReplyCooldownSeconds: 3 * 60, // 3 分钟
  sandboxDailyReplies: 10, // 每站点自然日最多 10 条（待审计入）
  normalTopicCooldownSeconds: 60, // 60 秒
  normalReplyCooldownSeconds: 15, // 15 秒
};

export interface SandboxUserState {
  role: string;
  createdAt: Date;
  receivedLikes: number;
  sandboxUntil?: Date | null;
}

export interface SandboxStatus {
  inSandbox: boolean;
  daysElapsed: number;
  daysRemaining: number;
  receivedLikes: number;
  likesRemaining: number;
  reason: string | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 新成员沙盒双条件退出判定（docs/08-moderation.md，docs/21-roles.md）：
 * - 注册满 7 天 **AND** 有效获赞 ≥ 3（任一未满仍为沙盒）
 * - 版主不自动跳过沙盒；仅管理员/所有者免除普通新成员沙盒
 */
export function evaluateSandboxStatus(
  user: SandboxUserState,
  now: Date = new Date(),
  policy: Pick<SandboxPolicy, "sandboxDays" | "requiredLikes"> = DEFAULT_SANDBOX_POLICY,
): SandboxStatus {
  if (user.role === "admin" || user.role === "owner") {
    return {
      inSandbox: false,
      daysElapsed: Math.max(0, (now.getTime() - user.createdAt.getTime()) / MS_PER_DAY),
      daysRemaining: 0,
      receivedLikes: Math.max(0, user.receivedLikes),
      likesRemaining: 0,
      reason: null,
    };
  }

  const elapsedMs = Math.max(0, now.getTime() - user.createdAt.getTime());
  const daysElapsed = elapsedMs / MS_PER_DAY;
  const requiredDays = Math.max(1, policy.sandboxDays);
  const requiredLikes = Math.max(1, policy.requiredLikes);
  const receivedLikes = Math.max(0, Math.floor(user.receivedLikes));

  const timeSatisfied = daysElapsed >= requiredDays;
  const likesSatisfied = receivedLikes >= requiredLikes;
  const inSandbox = !(timeSatisfied && likesSatisfied);

  const daysRemaining = timeSatisfied ? 0 : Math.max(0, Math.ceil(requiredDays - daysElapsed));
  const likesRemaining = likesSatisfied ? 0 : Math.max(0, requiredLikes - receivedLikes);

  let reason: string | null = null;
  if (inSandbox) {
    const missing: string[] = [];
    if (!timeSatisfied) missing.push(`注册满 ${requiredDays} 天（还差 ${daysRemaining} 天）`);
    if (!likesSatisfied) missing.push(`有效获赞 ≥ ${requiredLikes}（还差 ${likesRemaining} 赞）`);
    reason = `尚未满足退出沙盒双条件：需${missing.join("且")}`;
  }

  return {
    inSandbox,
    daysElapsed,
    daysRemaining,
    receivedLikes,
    likesRemaining,
    reason,
  };
}

/**
 * 计算指定时区当日 [00:00:00, 次日 00:00:00) 的 UTC 起止边界。
 */
export function getSiteDayBoundsUtc(
  now: Date = new Date(),
  timeZone: string = process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai",
): { dayKey: string; startUtc: Date; endUtc: Date } {
  let tz = timeZone;
  let dateFormatter: Intl.DateTimeFormat;
  try {
    dateFormatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    tz = "Asia/Shanghai";
    dateFormatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  const dayKey = dateFormatter.format(now);
  const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10));

  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    timeZoneName: "shortOffset",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const tzPart = offsetParts.find((p) => p.type === "timeZoneName")?.value ?? "GMT+0";
  const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(tzPart);
  let offsetMinutes = 0;
  if (match) {
    const sign = match[1] === "-" ? -1 : 1;
    offsetMinutes = sign * (Number.parseInt(match[2] ?? "0", 10) * 60 + Number.parseInt(match[3] ?? "0", 10));
  }

  const startUtc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) - offsetMinutes * 60_000);
  const endUtc = new Date(startUtc.getTime() + MS_PER_DAY);
  return { dayKey, startUtc, endUtc };
}

export interface RateCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
  inSandbox: boolean;
  reason?: string;
  dailyUsed?: number;
  dailyLimit?: number;
}

/**
 * 纯逻辑发文/回复限频与日额度判定（便于单元测试与服务复用）。
 */
export function evaluatePostingRateLimit(params: {
  kind: "topic" | "comment";
  inSandbox: boolean;
  lastCreatedAt: Date | null;
  dailyRepliesCount?: number;
  now?: Date;
  policy?: SandboxPolicy;
}): RateCheckResult {
  const now = params.now ?? new Date();
  const policy = params.policy ?? DEFAULT_SANDBOX_POLICY;
  const cooldownSeconds =
    params.kind === "topic"
      ? params.inSandbox
        ? policy.sandboxTopicCooldownSeconds
        : policy.normalTopicCooldownSeconds
      : params.inSandbox
        ? policy.sandboxReplyCooldownSeconds
        : policy.normalReplyCooldownSeconds;

  if (params.lastCreatedAt) {
    const elapsedSec = Math.floor((now.getTime() - params.lastCreatedAt.getTime()) / 1000);
    if (elapsedSec < cooldownSeconds) {
      const retryAfterSeconds = Math.max(1, cooldownSeconds - Math.max(0, elapsedSec));
      return {
        allowed: false,
        retryAfterSeconds,
        inSandbox: params.inSandbox,
        reason:
          params.kind === "topic"
            ? `发布主题过于频繁，请在 ${retryAfterSeconds} 秒后重试（已保留草稿）`
            : `发表回复过于频繁，请在 ${retryAfterSeconds} 秒后重试（已保留草稿）`,
      };
    }
  }

  if (params.kind === "comment" && params.inSandbox) {
    const used = Math.max(0, Math.floor(params.dailyRepliesCount ?? 0));
    if (used >= policy.sandboxDailyReplies) {
      const { endUtc } = getSiteDayBoundsUtc(now);
      const retryAfterSeconds = Math.max(1, Math.ceil((endUtc.getTime() - now.getTime()) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        inSandbox: true,
        dailyUsed: used,
        dailyLimit: policy.sandboxDailyReplies,
        reason: `新成员每日最多发表 ${policy.sandboxDailyReplies} 条回复（待审同样计入额度），请明日再试`,
      };
    }
    return {
      allowed: true,
      retryAfterSeconds: 0,
      inSandbox: true,
      dailyUsed: used,
      dailyLimit: policy.sandboxDailyReplies,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    inSandbox: params.inSandbox,
  };
}

/**
 * 读取用户在数据库中的实时沙盒状态。
 */
export async function getUserSandboxStatus(
  userId: string,
  options: { now?: Date; client?: DbQueryable; policy?: Pick<SandboxPolicy, "sandboxDays" | "requiredLikes"> } = {},
): Promise<SandboxStatus> {
  const db = options.client ?? getAppPool();
  const res = await db.query<{
    role: string;
    created_at: Date;
    received_likes: number;
    sandbox_until: Date;
  }>(
    `SELECT "role", "created_at", "received_likes", "sandbox_until"
     FROM "users"
     WHERE "id" = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("UNAUTHORIZED", { message: "用户不存在" });
  }
  return evaluateSandboxStatus(
    {
      role: row.role,
      createdAt: row.created_at,
      receivedLikes: row.received_likes,
      sandboxUntil: row.sandbox_until,
    },
    options.now ?? new Date(),
    options.policy,
  );
}

/**
 * 在数据库层面强校验发文/回复频率与沙盒日额度（待审计入，网络重试因在幂等层先命中而不重计）。
 */
export async function assertPostingRateLimit(params: {
  client: DbQueryable;
  userId: string;
  kind: "topic" | "comment";
  now?: Date;
  policy?: SandboxPolicy;
  timeZone?: string;
}): Promise<SandboxStatus> {
  const now = params.now ?? new Date();
  const policy = params.policy ?? DEFAULT_SANDBOX_POLICY;
  const status = await getUserSandboxStatus(params.userId, {
    now,
    client: params.client,
    policy,
  });

  if (params.kind === "topic") {
    const lastRes = await params.client.query<{ created_at: Date }>(
      `SELECT "created_at"
       FROM "topics"
       WHERE "author_id" = $1
         AND "status" IN ('pending_review', 'published', 'hidden', 'locked', 'removed')
       ORDER BY "created_at" DESC
       LIMIT 1`,
      [params.userId],
    );
    const check = evaluatePostingRateLimit({
      kind: "topic",
      inSandbox: status.inSandbox,
      lastCreatedAt: lastRes.rows[0]?.created_at ?? null,
      now,
      policy,
    });
    if (!check.allowed) {
      throw new AppError("RATE_LIMITED", {
        message: check.reason,
        retryAfter: check.retryAfterSeconds,
        details: {
          kind: "topic",
          inSandbox: status.inSandbox,
          retryAfter: check.retryAfterSeconds,
        },
      });
    }
    return status;
  }

  // comment: 查最近一条回复 + 站点自然日回复数（待审计入，不含已撤销/纯草稿）
  const { startUtc, endUtc } = getSiteDayBoundsUtc(now, params.timeZone);
  const statsRes = await params.client.query<{
    last_created_at: Date | null;
    daily_count: string;
  }>(
    `SELECT
       max("created_at") AS last_created_at,
       count(*) FILTER (
         WHERE "created_at" >= $2
           AND "created_at" < $3
           AND "status" IN ('pending_review', 'published', 'hidden', 'removed')
       )::text AS daily_count
     FROM "comments"
     WHERE "author_id" = $1
       AND "status" IN ('pending_review', 'published', 'hidden', 'removed')`,
    [params.userId, startUtc, endUtc],
  );

  const check = evaluatePostingRateLimit({
    kind: "comment",
    inSandbox: status.inSandbox,
    lastCreatedAt: statsRes.rows[0]?.last_created_at ?? null,
    dailyRepliesCount: Number(statsRes.rows[0]?.daily_count ?? 0),
    now,
    policy,
  });
  if (!check.allowed) {
    throw new AppError("RATE_LIMITED", {
      message: check.reason,
      retryAfter: check.retryAfterSeconds,
      details: {
        kind: "comment",
        inSandbox: status.inSandbox,
        dailyUsed: check.dailyUsed ?? null,
        dailyLimit: check.dailyLimit ?? null,
        retryAfter: check.retryAfterSeconds,
      },
    });
  }
  return status;
}

export interface ActiveRestriction {
  id: string;
  kind: string;
  categoryId: string | null;
  endsAt: Date | null;
  caseId: string;
}

/**
 * 查询用户在指定分类下是否处于有效禁言或全站限制（到点自动恢复）。
 */
export async function getActiveRestriction(params: {
  client: DbQueryable;
  userId: string;
  categoryId?: string | null;
  kinds?: readonly string[];
  now?: Date;
}): Promise<ActiveRestriction | null> {
  const now = params.now ?? new Date();
  const kinds = params.kinds ?? ["mute", "ban", "restrict"];

  const res = await params.client.query<{
    id: string;
    kind: string;
    category_id: string | null;
    ends_at: Date | null;
    case_id: string;
  }>(
    `SELECT "id"::text, "kind", "category_id"::text, "ends_at", "case_id"::text
     FROM "restrictions"
     WHERE "user_id" = $1
       AND "revoked_at" IS NULL
       AND "kind" = ANY($2::text[])
       AND "starts_at" <= $3
       AND ("ends_at" IS NULL OR "ends_at" > $3)
       AND ($4::bigint IS NULL OR "category_id" IS NULL OR "category_id" = $4::bigint)
     ORDER BY ("category_id" IS NULL) DESC, "ends_at" DESC NULLS FIRST
     LIMIT 1`,
    [params.userId, [...kinds], now, params.categoryId ?? null],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    categoryId: row.category_id,
    endsAt: row.ends_at,
    caseId: row.case_id,
  };
}

/**
 * 强校验用户在指定分类下未被禁言/限制（仅限制本区新帖、回复和编辑，不拦公开阅读与申诉，R026）。
 */
export async function assertNotMutedInCategory(params: {
  client: DbQueryable;
  userId: string;
  categoryId: string;
  now?: Date;
}): Promise<void> {
  const active = await getActiveRestriction({
    client: params.client,
    userId: params.userId,
    categoryId: params.categoryId,
    kinds: ["mute", "ban", "restrict"],
    now: params.now,
  });
  if (active) {
    const scopeLabel = active.categoryId ? "该分类" : "全站";
    const untilText = active.endsAt ? `至 ${active.endsAt.toISOString()}` : "（长期）";
    throw new AppError("ACCOUNT_RESTRICTED", {
      message: `你在${scopeLabel}处于禁言或限制状态${untilText}，暂不能发帖、回复或编辑`,
      details: {
        restrictionId: active.id,
        categoryId: active.categoryId,
        kind: active.kind,
        endsAt: active.endsAt ? active.endsAt.toISOString() : null,
      },
    });
  }
}

/**
 * 检查用户当前是否处于邀请发码冻结期（供邀请发码模块复用）。
 */
export async function hasActiveInviteFreeze(
  client: DbQueryable,
  userId: string,
  now: Date = new Date(),
): Promise<ActiveRestriction | null> {
  return getActiveRestriction({
    client,
    userId,
    categoryId: null,
    kinds: ["invite_freeze"],
    now,
  });
}
