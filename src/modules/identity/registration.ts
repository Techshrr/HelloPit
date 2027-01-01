import type { Pool, PoolClient } from "pg";
import { getAppPool } from "@/db/client";
import { hashPassword, hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import { enqueueMailJob } from "@/modules/mail";
import { hashInviteCode } from "@/modules/invites/service";
import { findUnresolvedLegalPlaceholders } from "@/modules/privacy/legal-admin";
import { getDefaultSection } from "@/modules/site/defaults";
import type { RegistrationSection, SeedSection, SiteSection } from "@/contracts/settings";
import { createSession, type CreateSessionResult } from "./session";
import { findAuthChallengeByToken } from "./pending";

/** 初始注册发放积分（系统钱包双分录发放，docs/04-onboarding.md / M3-01） */
export const INITIAL_SIGNUP_POINTS = 10;
/** 新用户沙盒期默认 7 天 */
export const DEFAULT_SANDBOX_DAYS = 7;

/** 扩展注册模式（兼容 open / hybrid / invite_only / closed） */
export type ExtendedRegistrationMode = "open" | "hybrid" | "invite_only" | "closed";

/**
 * 保留用户名与全部一级路由（docs/03-auth.md）。
 * 统一按小写比对。
 */
export const RESERVED_USERNAMES = new Set<string>([
  // 系统与管理保留词
  "admin",
  "administrator",
  "api",
  "support",
  "system",
  "root",
  "moderator",
  "mod",
  "owner",
  "staff",
  "official",
  "security",
  "help",
  "service",
  "bot",
  "postmaster",
  "webmaster",
  "hostmaster",
  "noreply",
  "null",
  "undefined",
  "guest",
  "anonymous",
  // 全部一级路由
  "login",
  "logout",
  "register",
  "signup",
  "signin",
  "verify",
  "verify-email",
  "complete-signup",
  "forgot-password",
  "reset-password",
  "waitlist",
  "invite",
  "invites",
  "auth",
  "oauth",
  "google",
  "github",
  "settings",
  "install",
  "maintenance",
  "credits",
  "about",
  "legal",
  "search",
  "notifications",
  "bookmarks",
  "following",
  "drafts",
  "new",
  "me",
  "ruling",
  "rulings",
  "appeals",
  "jump",
  "growth",
  "check-in",
  "checkins",
  "tasks",
  "rankings",
  "giveaways",
  "users",
  "user",
  "topics",
  "topic",
  "comments",
  "comment",
  "categories",
  "category",
  "tags",
  "tag",
  "healthz",
  "readyz",
  "assets",
  "uploads",
  "static",
  "public",
  "mail",
  "privacy",
  "terms",
  "guidelines",
  "cookies",
  "disclaimer",
  "dmca",
  "status",
  "feed",
  "rss",
  "sitemap",
  "robots",
  "favicon",
  "manifest",
  "console",
  "dashboard",
]);

/**
 * 校验用户名格式与保留字规则（docs/03-auth.md）：
 * ASCII 字母开头，3–24 位字母、数字、下划线，小写唯一，拒保留字与一级路由。
 */
export function validateAndNormalizeUsername(raw: string): string {
  const trimmed = raw.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{2,23}$/.test(trimmed)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "用户名须以 ASCII 字母开头，3–24 位字母、数字或下划线",
      details: { field: "username" },
    });
  }
  const lower = trimmed.toLowerCase();
  if (RESERVED_USERNAMES.has(lower)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "该用户名属于系统保留词或路由，请换一个",
      details: { field: "username" },
    });
  }
  return lower;
}

/**
 * 判断注册时刻是否落入种子用户窗口 [launch_at, deadline_at)（左闭右开，截止瞬间不授）。
 */
export function isWithinSeedWindow(params: {
  enabled: boolean;
  launchAt: string | null | undefined;
  windowDays: number;
  now: Date;
}): boolean {
  if (!params.enabled || !params.launchAt) return false;
  const launchMs = Date.parse(params.launchAt);
  if (!Number.isFinite(launchMs)) return false;
  const windowDays = Math.max(1, params.windowDays);
  const deadlineMs = launchMs + windowDays * 24 * 60 * 60 * 1000;
  const nowMs = params.now.getTime();
  return nowMs >= launchMs && nowMs < deadlineMs;
}

export interface LiveRegistrationPolicy {
  enabled: boolean;
  mode: ExtendedRegistrationMode;
  policyRevision: number;
  githubVeteran: boolean;
  minDays: number;
  minPublicRepos: number;
  monthlyInvites: number;
  inviteDays: number;
  pendingMinutes: number;
  seed: SeedSection;
  site: SiteSection;
  growthDefaults: { showLevel: boolean; joinRanking: boolean };
  sandboxDays: number;
  mandatoryLegalDocs: Array<{
    id: string;
    slug: string;
    locale: string;
    revision: number;
  }>;
}

/**
 * 在事务内锁定并读取最新注册策略、种子窗口与在用必选法律版本。
 * 若库中无已发布 settings 行，安全回退 contracts/settings.json 默认值（revision=1）。
 */
export async function loadLockedRegistrationPolicy(
  client: PoolClient,
  preferredLocale = "zh-CN",
): Promise<LiveRegistrationPolicy> {
  // 事务级咨询锁与后台 settings publish 保持串行
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('openforum:settings:registration'))`);

  const settingsRes = await client.query<{
    config_key: string;
    value: unknown;
    revision: string;
  }>(
    `SELECT "config_key", "value", "revision"::text
     FROM "settings"
     WHERE "config_key" IN ('registration', 'seed', 'site', 'growth', 'moderation')
       AND "state" = 'published'
     ORDER BY "revision" DESC, "id" DESC`,
  );

  const byKey = new Map<string, { value: Record<string, unknown>; revision: number }>();
  for (const row of settingsRes.rows) {
    if (!byKey.has(row.config_key) && row.value && typeof row.value === "object") {
      byKey.set(row.config_key, {
        value: row.value as Record<string, unknown>,
        revision: Number(row.revision),
      });
    }
  }

  const defaultReg = getDefaultSection("registration") as RegistrationSection;
  const regEntry = byKey.get("registration");
  const regVal = regEntry?.value ?? (defaultReg as unknown as Record<string, unknown>);
  const rawMode = String(regVal.mode ?? defaultReg.mode);
  const mode: ExtendedRegistrationMode =
    rawMode === "hybrid" || rawMode === "invite_only" || rawMode === "closed"
      ? rawMode
      : "open";
  const policyRevision = regEntry ? Math.max(1, regEntry.revision) : 1;

  const defaultSeed = getDefaultSection("seed") as SeedSection;
  const seedVal = byKey.get("seed")?.value ?? (defaultSeed as unknown as Record<string, unknown>);
  const seed: SeedSection = {
    enabled: Boolean(seedVal.enabled ?? defaultSeed.enabled),
    launchAt: typeof seedVal.launchAt === "string" ? seedVal.launchAt : null,
    windowDays: Number(seedVal.windowDays ?? defaultSeed.windowDays),
    badge: typeof seedVal.badge === "string" ? seedVal.badge : defaultSeed.badge,
    label: typeof seedVal.label === "string" ? seedVal.label : defaultSeed.label,
  };

  const defaultSite = getDefaultSection("site") as SiteSection;
  const siteVal = byKey.get("site")?.value ?? (defaultSite as unknown as Record<string, unknown>);
  const site: SiteSection = {
    name: typeof siteVal.name === "string" ? siteVal.name : defaultSite.name,
    shortName: typeof siteVal.shortName === "string" ? siteVal.shortName : defaultSite.shortName,
    description: typeof siteVal.description === "string" ? siteVal.description : defaultSite.description,
    locale: siteVal.locale === "en" ? "en" : "zh-CN",
    timezone: typeof siteVal.timezone === "string" ? siteVal.timezone : defaultSite.timezone,
    public: Boolean(siteVal.public ?? defaultSite.public),
    contactEmail:
      typeof siteVal.contactEmail === "string" ? siteVal.contactEmail : defaultSite.contactEmail,
    icp: typeof siteVal.icp === "string" ? siteVal.icp : null,
    policeRecord: typeof siteVal.policeRecord === "string" ? siteVal.policeRecord : null,
  };

  const growthVal = byKey.get("growth")?.value;
  const growthDefaults = {
    showLevel: typeof growthVal?.showLevel === "boolean" ? growthVal.showLevel : false,
    joinRanking: typeof growthVal?.joinRanking === "boolean" ? growthVal.joinRanking : false,
  };

  const modVal = byKey.get("moderation")?.value;
  const sandboxDays =
    typeof modVal?.sandboxDays === "number" && modVal.sandboxDays >= 1
      ? modVal.sandboxDays
      : DEFAULT_SANDBOX_DAYS;

  // 锁定在用中文必选法律文档（仅采信已发布且不含未解析 {{...}} 占位符的正式版本）
  const legalRes = await client.query<{
    id: string;
    slug: string;
    locale: string;
    revision: string;
    snapshot: unknown;
  }>(
    `SELECT "id"::text, "slug", "locale", "revision"::text, "snapshot"
     FROM "legal_documents"
     WHERE ("mandatory" = true OR "slug" IN ('terms', 'privacy', 'guidelines'))
       AND "status" = 'published'
       AND "locale" = $1
     ORDER BY "slug" ASC, "revision" DESC
     FOR SHARE`,
    [preferredLocale],
  );

  const seenLegalSlugs = new Set<string>();
  const mandatoryLegalDocs: Array<{
    id: string;
    slug: string;
    locale: string;
    revision: number;
  }> = [];
  for (const r of legalRes.rows) {
    if (seenLegalSlugs.has(r.slug)) continue;
    const bodyMd =
      r.snapshot && typeof r.snapshot === "object" && typeof (r.snapshot as { bodyMd?: unknown }).bodyMd === "string"
        ? (r.snapshot as { bodyMd: string }).bodyMd
        : "";
    if (!bodyMd.trim() || findUnresolvedLegalPlaceholders(bodyMd).length > 0) {
      continue;
    }
    seenLegalSlugs.add(r.slug);
    mandatoryLegalDocs.push({
      id: r.id,
      slug: r.slug,
      locale: r.locale,
      revision: Number(r.revision),
    });
  }

  return {
    enabled: regVal.enabled !== false,
    mode,
    policyRevision,
    githubVeteran: Boolean(regVal.githubVeteran ?? defaultReg.githubVeteran),
    minDays: Number(regVal.minDays ?? defaultReg.minDays),
    minPublicRepos: Number(regVal.minPublicRepos ?? defaultReg.minPublicRepos),
    monthlyInvites: Number(regVal.monthlyInvites ?? defaultReg.monthlyInvites),
    inviteDays: Number(regVal.inviteDays ?? defaultReg.inviteDays),
    pendingMinutes: Number(regVal.pendingMinutes ?? defaultReg.pendingMinutes),
    seed,
    site,
    growthDefaults,
    sandboxDays,
    mandatoryLegalDocs,
  };
}

export async function readPublicRegistrationContext(
  pool: Pool = getAppPool(),
): Promise<{
  mode: ExtendedRegistrationMode;
  enabled: boolean;
  policyRevision: number;
  siteName: string;
  contactEmail: string;
  timezone: string;
  mandatoryLegalDocs: Array<{
    id: string;
    slug: string;
    locale: string;
    revision: number;
  }>;
    features: {
      google: boolean;
      github: boolean;
      oneTap: boolean;
      turnstile: boolean;
    };
    githubVeteran: boolean;
    googleClientId: string | null;
    turnstileSiteKey: string | null;
  }> {
  const client = await pool.connect();
  try {
    const policy = await loadLockedRegistrationPolicy(client);
    const featRes = await client.query<{ value: Record<string, unknown> }>(
      `SELECT "value" FROM "settings"
       WHERE "config_key" = 'features' AND "state" = 'published'
       ORDER BY "revision" DESC, "id" DESC LIMIT 1`,
    );
    const featVal = featRes.rows[0]?.value ?? {};
    const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || null;
    const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || null;
    return {
      mode: policy.mode,
      enabled: policy.enabled,
      policyRevision: policy.policyRevision,
      siteName: policy.site.name,
      contactEmail: policy.site.contactEmail ?? "support@example.invalid",
      timezone: policy.site.timezone,
      mandatoryLegalDocs: policy.mandatoryLegalDocs,
      githubVeteran: policy.githubVeteran,
      googleClientId,
      turnstileSiteKey,
      features: {
        google: Boolean(featVal.google),
        github: Boolean(featVal.github),
        oneTap: Boolean(featVal.oneTap),
        turnstile: Boolean(featVal.turnstile),
      },
    };
  } finally {
    client.release();
  }
}

export interface FinalizeRegistrationInput {
  pendingToken: string;
  browserHash?: string | null;
  username: string;
  displayName?: string;
  password?: string;
  inviteCode?: string | null;
  inviteHintToken?: string | null;
  policyIds: string[];
  policyRevision: number;
  accept: boolean;
  privacyRead: boolean;
  agentLabel?: string | null;
  locale?: string;
  appUrl?: string;
  now?: Date;
  pool?: Pool;
  /** 可选钩子（仅用于集成测试在核销后模拟冲突验证全事务回滚） */
  beforeCommitHook?: (client: PoolClient) => Promise<void>;
}

export interface FinalizeRegistrationResult {
  user: {
    id: string;
    username: string;
    displayName: string;
    email: string;
    role: "user";
    status: "active";
  };
  session: CreateSessionResult;
  seedGranted: boolean;
  welcomeTemplate: "welcome" | "welcome_seed";
  inviteRedeemedId: string | null;
  initialPoints: number;
}

/**
 * 统一原子建号事务（docs/03-auth.md, docs/04-onboarding.md, M3-01）：
 * 1. 同事务锁 pending_signups、settings(registration/seed/site)、legal_documents、invites
 * 2. 校验邮箱验证证明、用户名规范与保留字、密码策略、条款版本与注册开关（变更返回 409 POLICY_CHANGED）
 * 3. 条件扣码：UPDATE invites SET used_count = used_count + 1 WHERE used_count < max_uses AND status='active' AND expires_at > now() RETURNING id
 * 4. 建 users（唯一冲突整笔回滚不扣码）、可选 identities、redemptions
 * 5. 窗口 [launch_at, deadline_at) 精确授予 seed_member 徽章
 * 6. 初始化 growth_accounts + 用户钱包 + 系统钱包双分录发放 10 积分
 * 7. 写入 consents + 单一 welcome 或 welcome_seed outbox 与 mail_jobs
 * 8. 消费 pending_signups
 * 9. 提交后签发新会话（调用方在事务成功后才下发 Cookie）
 */
export async function finalizeRegistration(
  input: FinalizeRegistrationInput,
): Promise<FinalizeRegistrationResult> {
  if (!input.accept || !input.privacyRead) {
    throw new AppError("VALIDATION_ERROR", {
      message: "请阅读并勾选同意社区条款与隐私政策",
    });
  }

  const username = validateAndNormalizeUsername(input.username);
  const displayName = (input.displayName?.trim() || input.username.trim()).slice(0, 40);
  if (!displayName) {
    throw new AppError("VALIDATION_ERROR", {
      message: "显示名不能为空",
      details: { field: "displayName" },
    });
  }

  const pool = input.pool ?? getAppPool();
  const now = input.now ?? new Date();
  const pendingDigest = hashToken(input.pendingToken.trim());
  const appUrl = input.appUrl ?? process.env.APP_URL?.trim() ?? "http://127.0.0.1:3000";

  // 先在事务外预查一次 pending 以决定是否需要在事务外做高耗时 scrypt（避免持锁期间耗 CPU）
  const preCheck = await pool.query<{
    id: string;
    email_key: string;
    provider: string | null;
    consumed_at: Date | null;
    expires_at: Date;
  }>(
    `SELECT "id"::text, "email_key", "provider", "consumed_at", "expires_at"
     FROM "pending_signups"
     WHERE "digest" = $1`,
    [pendingDigest],
  );
  const preRow = preCheck.rows[0];
  if (!preRow || preRow.consumed_at !== null || preRow.expires_at.getTime() <= now.getTime()) {
    throw new AppError("TOKEN_EXPIRED", {
      message: "注册会话已失效，请重新验证邮箱或第三方账号",
    });
  }

  // 本地邮箱注册必须提供密码；第三方注册允许无密码
  const isOauthSignup = Boolean(preRow.provider);
  let passwordHash: string | null = null;
  if (!isOauthSignup) {
    if (!input.password) {
      throw new AppError("VALIDATION_ERROR", {
        message: "本地账号注册必须设置登录密码",
        details: { field: "password" },
      });
    }
    passwordHash = await hashPassword(input.password, {
      username,
      email: preRow.email_key,
    });
  } else if (input.password) {
    passwordHash = await hashPassword(input.password, {
      username,
      email: preRow.email_key,
    });
  }

  // 解析可选的邀请码线索（事务前只读解码，真正核销仍在事务内条件 UPDATE）
  let hintedInviteId: string | null = null;
  if (!input.inviteCode && input.inviteHintToken) {
    const hint = await findAuthChallengeByToken<{ inviteId?: string }>(
      input.inviteHintToken,
      "invite_hint",
      { client: pool },
    );
    if (
      hint &&
      hint.consumedAt === null &&
      hint.expiresAt.getTime() > now.getTime() &&
      hint.payload?.inviteId
    ) {
      hintedInviteId = hint.payload.inviteId;
    }
  }

  const client = await pool.connect();
  let committedUserId = "";
  let committedEmail = "";
  let seedGranted = false;
  let welcomeTemplate: "welcome" | "welcome_seed" = "welcome";
  let inviteRedeemedId: string | null = null;

  try {
    await client.query("BEGIN");

    // 1. 锁定 pending_signups
    const pendingRes = await client.query<{
      id: string;
      email_key: string;
      verified_at: Date | null;
      provider: string | null;
      subject: string | null;
      browser_hash: string;
      invite_id: string | null;
      bypass_evidence: Record<string, unknown>;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT
         "id"::text, "email_key", "verified_at", "provider", "subject",
         "browser_hash", "invite_id"::text, "bypass_evidence", "expires_at", "consumed_at"
       FROM "pending_signups"
       WHERE "digest" = $1
       FOR UPDATE`,
      [pendingDigest],
    );
    const pending = pendingRes.rows[0];
    if (!pending || pending.consumed_at !== null || pending.expires_at.getTime() <= now.getTime()) {
      throw new AppError("TOKEN_EXPIRED", {
        message: "注册会话已失效或已被使用，请重新发起",
      });
    }
    if (!pending.verified_at) {
      throw new AppError("FORBIDDEN", {
        message: "请先完成邮箱验证后再完成注册",
      });
    }
    if (input.browserHash && pending.browser_hash && pending.browser_hash !== input.browserHash) {
      // 允许跨设备邮箱验证后重新建立的 pending（已在 verify-email 时绑定当前浏览器）
      // 若浏览器 hash 明确存在且不匹配，拒绝跨浏览器劫持 pending Cookie
      throw new AppError("CSRF_INVALID", {
        message: "注册会话与当前浏览器不匹配，请重新验证邮箱",
      });
    }

    // 2. 锁定策略、种子窗口与在用法律版本
    const policy = await loadLockedRegistrationPolicy(client, input.locale ?? "zh-CN");
    if (!policy.enabled || policy.mode === "closed") {
      throw new AppError("POLICY_CHANGED", {
        message: "站点当前已暂停新用户注册",
        details: { reason: "REGISTRATION_CLOSED", policyRevision: policy.policyRevision },
      });
    }
    if (input.policyRevision !== policy.policyRevision) {
      throw new AppError("POLICY_CHANGED", {
        message: "注册策略或条款版本已更新，请核对最新内容后重新确认",
        details: {
          currentRevision: policy.policyRevision,
          submittedRevision: input.policyRevision,
        },
      });
    }

    // 校验必选三份中文法律文档（terms、privacy、guidelines）必须全部已发布且已确认
    const requiredLegalSlugs = ["terms", "privacy", "guidelines"] as const;
    const publishedLegalSlugs = new Set(policy.mandatoryLegalDocs.map((d) => d.slug));
    const missingLegalSlugs = requiredLegalSlugs.filter((s) => !publishedLegalSlugs.has(s));
    if (missingLegalSlugs.length > 0) {
      throw new AppError("POLICY_CHANGED", {
        message: "站点服务条款、隐私政策或社区准则尚未发布完整，暂不开放新用户注册",
        details: {
          reason: "legal_incomplete",
          missingLegalSlugs,
          currentRevision: policy.policyRevision,
        },
      });
    }

    // 校验用户确认的 policyIds 必须覆盖全部已发布必选法律文档
    const submittedPolicySet = new Set(input.policyIds);
    for (const doc of policy.mandatoryLegalDocs) {
      if (!submittedPolicySet.has(doc.id)) {
        throw new AppError("POLICY_CHANGED", {
          message: "必选法律文档已更新，请重新阅读并确认全部条款",
          details: {
            missingDocId: doc.id,
            missingSlug: doc.slug,
            currentRevision: policy.policyRevision,
          },
        });
      }
    }

    // 3. 核销邀请码（主动填错码绝不静默丢弃；open 允许无码；hybrid 可核验 GitHub 老号豁免）
    const explicitInviteCode = input.inviteCode?.trim() || "";
    const emailHash = hashToken(`email:${pending.email_key}`);
    let inviteCreatorId: string | null = null;
    const candidateInviteId = explicitInviteCode ? null : (hintedInviteId ?? pending.invite_id);

    if (explicitInviteCode) {
      const codeHash = hashInviteCode(explicitInviteCode);
      const invRes = await client.query<{
        id: string;
        creator_id: string;
        email_hash: string | null;
      }>(
        `UPDATE "invites"
         SET "used_count" = "used_count" + 1,
             "status" = CASE WHEN "used_count" + 1 >= "max_uses" THEN 'used' ELSE "status" END,
             "updated_at" = $2
         WHERE "code_hash" = $1
           AND "used_count" < "max_uses"
           AND "status" = 'active'
           AND "expires_at" > $2
           AND ("email_hash" IS NULL OR "email_hash" = $3)
         RETURNING "id"::text, "creator_id"::text, "email_hash"`,
        [codeHash, now, emailHash],
      );
      const inv = invRes.rows[0];
      if (!inv) {
        throw new AppError("INVITE_INVALID", {
          message: "邀请码无效、已过期、不匹配当前邮箱或已被使用",
        });
      }
      inviteRedeemedId = inv.id;
      inviteCreatorId = inv.creator_id;
    } else if (candidateInviteId) {
      const invRes = await client.query<{
        id: string;
        creator_id: string;
      }>(
        `UPDATE "invites"
         SET "used_count" = "used_count" + 1,
             "status" = CASE WHEN "used_count" + 1 >= "max_uses" THEN 'used' ELSE "status" END,
             "updated_at" = $2
         WHERE "id" = $1
           AND "used_count" < "max_uses"
           AND "status" = 'active'
           AND "expires_at" > $2
           AND ("email_hash" IS NULL OR "email_hash" = $3)
         RETURNING "id"::text, "creator_id"::text`,
        [candidateInviteId, now, emailHash],
      );
      const inv = invRes.rows[0];
      if (inv) {
        inviteRedeemedId = inv.id;
        inviteCreatorId = inv.creator_id;
      } else if (policy.mode === "invite_only") {
        throw new AppError("INVITE_INVALID", {
          message: "邀请码已失效或已被使用，请重新输入有效邀请码",
        });
      }
    }

    if (!inviteRedeemedId) {
      if (policy.mode === "invite_only") {
        throw new AppError("INVITE_REQUIRED", {
          message: "当前站点仅限受邀注册，请输入有效邀请码",
        });
      }
      if (policy.mode === "hybrid") {
        const evidence = pending.bypass_evidence ?? {};
        const veteranApproved =
          policy.githubVeteran &&
          evidence.rule === "github_veteran" &&
          evidence.passed === true;
        if (!veteranApproved) {
          throw new AppError("INVITE_REQUIRED", {
            message: "当前处于混合准入模式，请填写有效邀请码或申请候补",
          });
        }
      }
    }

    // 4. 创建用户（邮箱/用户名/第三方身份冲突均整笔回滚，绝不扣码）
    const emailOriginal =
      typeof pending.bypass_evidence?.emailOriginal === "string"
        ? pending.bypass_evidence.emailOriginal
        : pending.email_key;
    const sandboxUntil = new Date(now.getTime() + policy.sandboxDays * 24 * 60 * 60 * 1000);

    const userInsert = await client.query<{ id: string }>(
      `INSERT INTO "users"
         ("username", "email", "email_key", "password_hash", "verified_at",
          "display_name", "role", "status", "auth_epoch", "sandbox_until",
          "reputation", "received_likes", "mail_prefs", "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, $5, $6, 'user', 'active', 0, $7, 0, 0, '{}'::jsonb, $8, $8)
       RETURNING "id"::text`,
      [
        username,
        emailOriginal,
        pending.email_key,
        passwordHash,
        pending.verified_at,
        displayName,
        sandboxUntil,
        now,
      ],
    );
    committedUserId = userInsert.rows[0]!.id;
    committedEmail = emailOriginal;

    // 绑定第三方身份（若存在）
    if (pending.provider && pending.subject) {
      await client.query(
        `INSERT INTO "identities"
           ("user_id", "provider", "subject", "linked_at", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $4, $4)`,
        [committedUserId, pending.provider, pending.subject, now],
      );
    }

    // 写入邀请兑换记录
    if (inviteRedeemedId && inviteCreatorId) {
      await client.query(
        `INSERT INTO "redemptions"
           ("invite_id", "user_id", "inviter_id", "redeemed_at", "created_at", "updated_at")
         VALUES ($1, $2, $3, $4, $4, $4)`,
        [inviteRedeemedId, committedUserId, inviteCreatorId, now],
      );
    }

    // 5. 种子用户窗口 [launch_at, deadline_at) 精确判断
    if (
      isWithinSeedWindow({
        enabled: policy.seed.enabled,
        launchAt: policy.seed.launchAt,
        windowDays: policy.seed.windowDays,
        now,
      })
    ) {
      const badgeRes = await client.query<{ id: string; name: string }>(
        `SELECT "id"::text, "name" FROM "badges" WHERE "slug" = $1`,
        [policy.seed.badge || "seed_member"],
      );
      const seedBadge = badgeRes.rows[0];
      if (seedBadge) {
        await client.query(
          `INSERT INTO "user_badges"
             ("user_id", "badge_id", "reason", "granted_at", "revoked_at", "created_at", "updated_at")
           VALUES ($1, $2, '种子用户开放窗口注册授予', $3, NULL, $3, $3)
           ON CONFLICT ("user_id", "badge_id") DO NOTHING`,
          [committedUserId, seedBadge.id, now],
        );
        seedGranted = true;
        welcomeTemplate = "welcome_seed";
      }
    }

    // 6. 初始化 growth_accounts
    const levelRevRes = await client.query<{ rev: string | null }>(
      `SELECT MAX("revision")::text AS rev FROM "level_rules"`,
    );
    const rulesRevision = levelRevRes.rows[0]?.rev ?? "1";
    await client.query(
      `INSERT INTO "growth_accounts"
         ("user_id", "xp", "level", "rules_revision", "actual_total", "actual_streak",
          "display_streak", "longest", "last_day", "show_level", "join_ranking",
          "created_at", "updated_at")
       VALUES ($1, 0, 1, $2, 0, 0, 0, 0, NULL, $3, $4, $5, $5)`,
      [
        committedUserId,
        rulesRevision,
        policy.growthDefaults.showLevel,
        policy.growthDefaults.joinRanking,
        now,
      ],
    );

    // 7. 用户钱包与系统钱包双分录发放 10 积分（满足 trg_transfers_double_entry 延迟触发器）
    await client.query(
      `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind", "created_at", "updated_at")
       VALUES (NULL, 0, 0, 'system', $1, $1)
       ON CONFLICT ("kind") WHERE "kind" = 'system' DO NOTHING`,
      [now],
    );
    const sysWalletRes = await client.query<{ id: string }>(
      `SELECT "id"::text FROM "wallets" WHERE "kind" = 'system' FOR UPDATE`,
    );
    const sysWalletId = sysWalletRes.rows[0]!.id;

    const userWalletRes = await client.query<{ id: string }>(
      `INSERT INTO "wallets" ("user_id", "balance", "frozen", "kind", "created_at", "updated_at")
       VALUES ($1, $2, 0, 'user', $3, $3)
       RETURNING "id"::text`,
      [committedUserId, String(INITIAL_SIGNUP_POINTS), now],
    );
    const userWalletId = userWalletRes.rows[0]!.id;

    await client.query(
      `UPDATE "wallets"
       SET "balance" = "balance" - $2, "updated_at" = $3
       WHERE "id" = $1`,
      [sysWalletId, String(INITIAL_SIGNUP_POINTS), now],
    );

    const transferRes = await client.query<{ id: string }>(
      `INSERT INTO "transfers"
         ("idem_key", "from_id", "to_id", "amount", "kind", "resource_id", "reverses_id",
          "created_at", "updated_at")
       VALUES ($1, $2, $3, $4, 'signup_grant', $5, NULL, $6, $6)
       RETURNING "id"::text`,
      [
        `signup_grant:${committedUserId}`,
        sysWalletId,
        userWalletId,
        String(INITIAL_SIGNUP_POINTS),
        committedUserId,
        now,
      ],
    );
    const transferId = transferRes.rows[0]!.id;

    await client.query(
      `INSERT INTO "entries" ("transfer_id", "wallet_id", "delta", "created_at", "updated_at")
       VALUES
         ($1, $2, $3, $5, $5),
         ($1, $4, $6, $5, $5)`,
      [
        transferId,
        sysWalletId,
        String(-INITIAL_SIGNUP_POINTS),
        userWalletId,
        now,
        String(INITIAL_SIGNUP_POINTS),
      ],
    );

    // 8. 写入 consents 政策同意回执
    for (const docId of submittedPolicySet) {
      await client.query(
        `INSERT INTO "consents" ("user_id", "document_id", "action", "occurred_at", "created_at", "updated_at")
         VALUES ($1, $2, 'accept', $3, $3, $3)
         ON CONFLICT ("user_id", "document_id", "action") DO NOTHING`,
        [committedUserId, docId, now],
      );
    }

    // 9. 写入单一 welcome 或 welcome_seed outbox 事件与 mail_jobs
    const eventKey = `${welcomeTemplate}:${committedUserId}`;
    await client.query(
      `INSERT INTO "outbox"
         ("event_key", "kind", "aggregate_id", "revision", "payload", "state", "attempts", "next_at",
          "created_at", "updated_at")
       VALUES ($1, $2, $3, 1, $4::jsonb, 'pending', 0, $5, $5, $5)
       ON CONFLICT ("event_key") DO NOTHING`,
      [
        eventKey,
        `mail.${welcomeTemplate}`,
        committedUserId,
        JSON.stringify({
          userId: committedUserId,
          username,
          template: welcomeTemplate,
          ...(seedGranted ? { badge: policy.seed.label } : {}),
        }),
        now,
      ],
    );

    await enqueueMailJob(client, {
      eventKey,
      template: welcomeTemplate,
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      payload: {
        userId: committedUserId,
        to: committedEmail,
        template: welcomeTemplate,
        siteName: policy.site.name,
        contactEmail: policy.site.contactEmail ?? "support@example.invalid",
        appUrl,
        timezone: policy.site.timezone,
        variables:
          welcomeTemplate === "welcome_seed"
            ? { username, badge: policy.seed.label }
            : { siteName: policy.site.name, username },
      },
    });

    // 10. 消费 pending_signups
    await client.query(
      `UPDATE "pending_signups"
       SET "consumed_at" = $2, "updated_at" = $2
       WHERE "id" = $1 AND "consumed_at" IS NULL`,
      [pending.id, now],
    );

    // 可选钩子（用于测试模拟核销后冲突触发整笔回滚）
    if (input.beforeCommitHook) {
      await input.beforeCommitHook(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr?.code === "23505") {
      if (pgErr.constraint?.includes("username")) {
        throw new AppError("VERSION_CONFLICT", {
          message: "该用户名已被占用，请更换其他用户名重试",
          details: { field: "username", reason: "USERNAME_TAKEN" },
        });
      }
      if (pgErr.constraint?.includes("email") || pgErr.constraint?.includes("identities")) {
        throw new AppError("IDENTITY_CONFLICT", {
          message: "该邮箱或第三方身份已关联其他账号，请直接登录",
        });
      }
    }
    throw err;
  } finally {
    client.release();
  }

  // 事务提交后才签发正式会话（严禁事务未提交先发 Cookie）
  const session = await createSession({
    userId: committedUserId,
    agentLabel: input.agentLabel,
    elevated: false,
    now,
    client: pool,
  });

  return {
    user: {
      id: committedUserId,
      username,
      displayName,
      email: committedEmail,
      role: "user",
      status: "active",
    },
    session,
    seedGranted,
    welcomeTemplate,
    inviteRedeemedId,
    initialPoints: INITIAL_SIGNUP_POINTS,
  };
}
