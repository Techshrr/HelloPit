import crypto from "node:crypto";
import { domainToASCII } from "node:url";
import type { PoolClient } from "pg";
import { z } from "zod";
import { getAppPool } from "@/db/client";
import { decryptEnvelope, encryptEnvelope, generateToken, hashToken, hmacDigest } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import {
  createCsrfToken,
  validateOriginAndFetchMetadata,
  verifyCsrfToken,
} from "@/lib/http/security";
import { logger } from "@/lib/logger";
import { RateLimiter } from "@/lib/rate-limit";
import { enqueueMailJob } from "@/modules/mail";
import { PgSiteRepository, SiteSettingsService, loadDefaultSettings } from "@/modules/site";
import type { AuthProvider, UserRole, UserStatus } from "@/contracts/auth";
import {
  parseCookieHeader,
  resolveSessionCookiePolicy,
  type SessionCookiePolicy,
} from "./cookies";
import {
  createSession,
  isPrivilegedRole,
  type CreateSessionResult,
  type DbQueryable,
} from "./session";
import {
  evaluateRegistrationAvailability,
  type RegistrationUnavailableReason,
} from "./registration-availability";

// ==================== Cookie 命名与策略 ====================

export type AuxCookieKind = "browser" | "csrf" | "pending" | "mfa" | "link" | "reauth";

const AUX_COOKIE_SUFFIX: Record<AuxCookieKind, string> = {
  browser: "of_browser",
  csrf: "of_csrf",
  pending: "of_pending",
  mfa: "of_mfa",
  link: "of_link",
  reauth: "of_reauth",
};

export const OAUTH_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const ONETAP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LINK_CONFIRM_TTL_MS = 10 * 60 * 1000;
export const REAUTH_PROOF_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_PENDING_MINUTES = 15;
export const BROWSER_COOKIE_TTL_SECONDS = 30 * 24 * 3600;
export const CSRF_COOKIE_TTL_SECONDS = 24 * 3600;

export const RESERVED_USERNAMES = new Set([
  "admin",
  "api",
  "auth",
  "bookmarks",
  "c",
  "check-in",
  "complete-signup",
  "credits",
  "drafts",
  "following",
  "forgot-password",
  "giveaways",
  "growth",
  "help",
  "install",
  "invite",
  "jump",
  "legal",
  "login",
  "logout",
  "mail",
  "maintenance",
  "me",
  "mod",
  "moderator",
  "new",
  "notifications",
  "owner",
  "privacy",
  "rankings",
  "register",
  "reset-password",
  "root",
  "ruling",
  "appeals",
  "search",
  "settings",
  "support",
  "system",
  "t",
  "tag",
  "tasks",
  "terms",
  "u",
  "verify-email",
  "waitlist",
  "about",
]);

export function getAuxCookieName(
  kind: AuxCookieKind,
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): string {
  const base = AUX_COOKIE_SUFFIX[kind];
  return policy.secure ? `__Host-${base}` : base;
}

export function buildOpaqueCookieHeader(params: {
  kind: AuxCookieKind;
  value: string;
  maxAgeSeconds: number;
  policy?: SessionCookiePolicy;
  httpOnly?: boolean;
}): string {
  const policy = params.policy ?? resolveSessionCookiePolicy();
  const name = getAuxCookieName(params.kind, policy);
  const maxAge = Math.max(0, Math.floor(params.maxAgeSeconds));
  const attrs = [
    `${name}=${params.value}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "SameSite=Lax",
  ];
  if (params.httpOnly !== false) {
    attrs.push("HttpOnly");
  }
  if (policy.secure) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function buildClearOpaqueCookieHeader(
  kind: AuxCookieKind,
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): string {
  const name = getAuxCookieName(kind, policy);
  const attrs = [
    `${name}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (policy.secure) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

export function readAuxCookie(
  source: Request | string | null | undefined,
  kind: AuxCookieKind,
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): string | null {
  const header =
    source && typeof source === "object" && "headers" in source
      ? source.headers.get("cookie")
      : source;
  const jar = parseCookieHeader(header);
  const val = jar.get(getAuxCookieName(kind, policy));
  if (!val || val.length < 8 || val.length > 512) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(val)) return null;
  return val;
}

export function generateBrowserId(): string {
  return generateToken(32);
}

export function hashBrowserId(rawBrowserId: string): string {
  return hashToken(`browser:${rawBrowserId}`);
}

export function getAppUrl(request?: Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, "");
  }
  if (request) {
    return new URL(request.url).origin.replace(/\/+$/, "");
  }
  return "http://127.0.0.1:3000";
}

export function getCsrfSecret(): string {
  const secret = process.env.CSRF_SECRET?.trim() || process.env.SESSION_PEPPER?.trim();
  if (!secret || secret.length < 16) {
    throw new AppError("INTERNAL_ERROR", {
      message: "缺少 CSRF_SECRET 安全配置",
    });
  }
  return secret;
}

export function csrfSubjectForSession(sessionId: string): string {
  return `s:${sessionId}`;
}

export function csrfSubjectForBrowser(browserHash: string): string {
  return `b:${browserHash}`;
}

export function issueBoundCsrfToken(subject: string): string {
  return createCsrfToken(getCsrfSecret(), subject);
}

export function validateOriginAndCsrf(
  request: Request,
  options: {
    subject: string;
    appUrl?: string;
    policy?: SessionCookiePolicy;
  },
): void {
  const appUrl = options.appUrl ?? getAppUrl(request);
  validateOriginAndFetchMetadata(request, appUrl);
  const headerToken = request.headers.get("x-csrf-token");
  const cookieToken = readAuxCookie(request, "csrf", options.policy);
  verifyCsrfToken({
    secret: getCsrfSecret(),
    headerToken,
    cookieToken,
    subject: options.subject,
  });
}

/**
 * 读取浏览器绑定标识；不存在时生成新值并标记 created=true。
 */
export function resolveBrowserBinding(
  request: Request,
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): { browserId: string; browserHash: string; created: boolean } {
  const existing = readAuxCookie(request, "browser", policy);
  if (existing && /^[A-Za-z0-9_-]{32,128}$/.test(existing)) {
    return {
      browserId: existing,
      browserHash: hashBrowserId(existing),
      created: false,
    };
  }
  const browserId = generateBrowserId();
  return {
    browserId,
    browserHash: hashBrowserId(browserId),
    created: true,
  };
}

// ==================== 邮箱规范化、脱敏与 PKCE ====================

export interface NormalizedEmail {
  deliveryEmail: string;
  emailKey: string;
}

/**
 * 邮箱规范化（docs/03-auth.md）：
 * - trim
 * - 仅接受 ASCII 本地部分
 * - 域名 IDNA 转 ASCII
 * - 小写比较作为 emailKey，保留原输入用于投递，禁止去点或去加号
 */
export function normalizeEmailAddress(raw: string): NormalizedEmail | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 254) return null;
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0 || atIdx !== trimmed.lastIndexOf("@") || atIdx === trimmed.length - 1) {
    return null;
  }
  const local = trimmed.slice(0, atIdx);
  const domainRaw = trimmed.slice(atIdx + 1);
  // 本版仅接受 ASCII 本地部分
  if (!/^[\x21-\x7e]+$/.test(local) || local.length > 64) {
    return null;
  }
  const asciiDomain = domainToASCII(domainRaw).toLowerCase();
  if (!asciiDomain || asciiDomain.length > 253 || !asciiDomain.includes(".")) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/.test(asciiDomain)) {
    return null;
  }
  const deliveryEmail = `${local}@${asciiDomain}`;
  const emailKey = `${local.toLowerCase()}@${asciiDomain}`;
  return { deliveryEmail, emailKey };
}

export function maskEmail(email: string | null | undefined): string {
  if (!email) return "***";
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const visible = local.length <= 1 ? "*" : `${local[0]}***`;
  return `${visible}@${domain}`;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  method: "S256";
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier, "ascii")
    .digest("base64url");
  return { codeVerifier, codeChallenge, method: "S256" };
}

export function constantTimeEqualHexString(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * 基于第三方昵称/邮箱本地部分生成符合规则的默认用户名建议（不占库）。
 */
export function suggestUsername(hint: string | null | undefined): string {
  let base = (hint ?? "")
    .toLowerCase()
    .replace(/@.*$/, "")
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!/^[a-z]/.test(base)) {
    base = `u_${base}`;
  }
  base = base.slice(0, 18);
  if (base.length < 3 || RESERVED_USERNAMES.has(base)) {
    base = `member_${crypto.randomBytes(3).toString("hex")}`;
  }
  return base.slice(0, 24);
}

// ==================== 注册与开关配置读取 ====================

export interface EffectiveRegistrationPolicy {
  enabled: boolean;
  mode: "open" | "hybrid" | "invite_only" | "closed";
  githubVeteran: boolean;
  minDays: number;
  minPublicRepos: number;
  pendingMinutes: number;
}

export interface EffectiveAuthFeatures {
  google: boolean;
  github: boolean;
  oneTap: boolean;
}

const HybridRegistrationSchema = z.object({
  enabled: z.boolean().default(true),
  mode: z.enum(["open", "hybrid", "invite_only", "closed"]),
  githubVeteran: z.boolean().default(false),
  minDays: z.number().int().min(0).max(3650).default(365),
  minPublicRepos: z.number().int().min(0).max(1000).default(1),
  pendingMinutes: z.number().int().min(5).max(120).default(DEFAULT_PENDING_MINUTES),
});

export async function loadEffectiveRegistrationPolicy(
  db?: DbQueryable,
): Promise<EffectiveRegistrationPolicy> {
  const defaults = loadDefaultSettings().registration;
  try {
    const queryable = db ?? getAppPool();
    // 先检查是否存在显式已发布的 hybrid 修订（兼容 docs/04 三档策略）
    const rawRes = await queryable.query<{ value: unknown }>(
      `SELECT "value" FROM "settings"
       WHERE "config_key" = 'registration' AND "state" = 'published'
       ORDER BY "revision" DESC, "id" DESC
       LIMIT 1`,
    );
    const rawVal = rawRes.rows[0]?.value;
    if (rawVal && typeof rawVal === "object" && (rawVal as { mode?: unknown }).mode === "hybrid") {
      const parsed = HybridRegistrationSchema.safeParse(rawVal);
      if (parsed.success) {
        return parsed.data;
      }
    }

    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const eff = await service.getEffectiveSection("registration");
    return {
      enabled: eff.values.enabled,
      mode: eff.values.mode,
      githubVeteran: eff.values.githubVeteran,
      minDays: eff.values.minDays,
      minPublicRepos: eff.values.minPublicRepos,
      pendingMinutes: eff.values.pendingMinutes,
    };
  } catch {
    return {
      enabled: defaults.enabled,
      mode: defaults.mode,
      githubVeteran: defaults.githubVeteran,
      minDays: defaults.minDays,
      minPublicRepos: defaults.minPublicRepos,
      pendingMinutes: defaults.pendingMinutes,
    };
  }
}

export async function loadEffectiveAuthFeatures(): Promise<EffectiveAuthFeatures> {
  const defaults = loadDefaultSettings().features;
  try {
    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const eff = await service.getEffectiveSection("features");
    return {
      google: eff.values.google,
      github: eff.values.github,
      oneTap: eff.values.oneTap,
    };
  } catch {
    return {
      google: defaults.google,
      github: defaults.github,
      oneTap: defaults.oneTap,
    };
  }
}

export async function loadSiteContactInfo(): Promise<{
  siteName: string;
  contactEmail: string | null;
  timezone: string;
}> {
  const defaults = loadDefaultSettings().site;
  try {
    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const eff = await service.getEffectiveSection("site");
    return {
      siteName: eff.values.name,
      contactEmail: eff.values.contactEmail,
      timezone: eff.values.timezone,
    };
  } catch {
    return {
      siteName: defaults.name,
      contactEmail: defaults.contactEmail,
      timezone: defaults.timezone,
    };
  }
}

/**
 * 写入安全审计记录与可选异步安全通知邮件（邮箱未配置时不阻断安全流程）。
 */
export async function recordSecurityAuditAndNotify(params: {
  userId: string;
  action: string;
  target: string;
  reason?: string;
  maskedDiff?: Record<string, unknown>;
  requestId: string;
  summary: string;
  appUrl?: string;
  client?: PoolClient;
}): Promise<void> {
  const db = params.client ?? getAppPool();
  await db.query(
    `INSERT INTO "audit" ("actor_id", "action", "target", "reason", "masked_diff", "request_id", "result")
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ok')`,
    [
      params.userId,
      params.action,
      params.target,
      params.reason ?? null,
      JSON.stringify(params.maskedDiff ?? {}),
      params.requestId,
    ],
  );

  // 安全通知邮件在事务内使用 SAVEPOINT 入队（外层回滚则一并回滚，避免误发信；异常仅回滚 savepoint）
  const savepointName = `sp_sec_mail_${crypto.randomBytes(4).toString("hex")}`;
  const hasTxClient = Boolean(params.client);
  try {
    if (hasTxClient) {
      await params.client!.query(`SAVEPOINT ${savepointName}`);
    }
    const userRes = await db.query<{ email: string }>(
      `SELECT "email" FROM "users" WHERE "id" = $1`,
      [params.userId],
    );
    const recipient = userRes.rows[0]?.email;
    const siteInfo = await loadSiteContactInfo();
    if (recipient && siteInfo.contactEmail) {
      const appUrl = params.appUrl ?? getAppUrl();
      const eventKey = `sec:${params.action}:${params.userId}:${params.requestId}:${crypto.randomBytes(4).toString("hex")}`;
      const formattedTime = new Intl.DateTimeFormat("zh-CN", {
        timeZone: siteInfo.timezone || "Asia/Shanghai",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date());
      await enqueueMailJob(hasTxClient ? params.client! : getAppPool(), {
        eventKey,
        template: "security_changed",
        expiresAt: new Date(Date.now() + 24 * 3600_000),
        payload: {
          userId: params.userId,
          to: recipient,
          template: "security_changed",
          siteName: siteInfo.siteName,
          contactEmail: siteInfo.contactEmail,
          appUrl,
          timezone: siteInfo.timezone,
          variables: {
            action: params.summary,
            time: formattedTime,
          },
        },
      });
    }
    if (hasTxClient) {
      await params.client!.query(`RELEASE SAVEPOINT ${savepointName}`);
    }
  } catch (err) {
    if (hasTxClient) {
      await params.client!.query(`ROLLBACK TO SAVEPOINT ${savepointName}`).catch(() => {});
      await params.client!.query(`RELEASE SAVEPOINT ${savepointName}`).catch(() => {});
    }
    logger.warn("security.mail_enqueue_skipped", {
      action: params.action,
      userId: params.userId,
      error: err,
    });
  }
}

export function createOAuthRateLimiter(): RateLimiter {
  return new RateLimiter({
    pg: getAppPool(),
  });
}

// ==================== 统一身份解析（resolveIdentity） ====================

export interface ResolveOAuthIdentityInput {
  provider: AuthProvider;
  intent: "login" | "link" | "reauth";
  subject: string;
  email: string | null;
  emailVerified: boolean;
  displayNameHint?: string | null;
  browserHash: string;
  expectedUserId?: string | null;
  sessionId?: string | null;
  sessionRecentlyElevated?: boolean;
  agentLabel?: string | null;
  returnTo?: string;
  bypassEvidence?: Record<string, unknown>;
  pendingMinutes?: number;
  now?: Date;
  db?: DbQueryable;
}

export type ResolveOAuthIdentityResult =
  | {
      next: "done";
      intent: "login";
      session: CreateSessionResult;
      userId: string;
      redirect: string;
    }
  | {
      next: "done";
      intent: "link";
      alreadyLinked: true;
      redirect: string;
    }
  | {
      next: "mfa";
      challengeId: string;
      mfaToken: string;
      userId: string;
      requiresEnroll: boolean;
    }
  | {
      next: "link";
      challengeId: string;
      provider: AuthProvider;
      maskedEmail: string;
    }
  | {
      next: "reauth";
      proof: string;
      userId: string;
    }
  | {
      next: "complete_signup";
      pendingToken: string;
      maskedEmail: string;
      suggestedUsername: string;
      bypassEvidence: Record<string, unknown>;
    }
  | {
      next: "verify_email";
      pendingToken: string;
      needsEmail: boolean;
      maskedEmail: string | null;
    }
  | {
      next: "login";
      conflict: "email_exists";
      message: string;
      provider: AuthProvider;
    }
  | {
      next: "registration_unavailable";
      reason: RegistrationUnavailableReason;
      message: string;
      provider: AuthProvider;
    };

/**
 * 统一第三方身份解析（docs/03-auth.md）：
 * - Google OAuth、GitHub OAuth、Google One Tap 共用此路径。
 * - 严禁仅凭相同邮箱自动合并账号。
 * - 未绑定新用户仅创建 pending_signups，绝不提前创建 users。
 * - 绑定 link 回调后仅生成二次确认挑战，需显式 POST /api/auth/link 完成入库。
 */
export async function resolveOAuthIdentity(
  input: ResolveOAuthIdentityInput,
): Promise<ResolveOAuthIdentityResult> {
  const db = input.db ?? getAppPool();
  const now = input.now ?? new Date();
  const cleanSubject = input.subject.trim();
  if (!cleanSubject || cleanSubject.length > 255) {
    throw new AppError("UNAUTHORIZED", { message: "第三方身份标识无效" });
  }

  // 查询现有绑定（按 provider + subject 唯一匹配）
  const existingIdentityRes = await db.query<{
    id: string;
    user_id: string;
    role: UserRole;
    status: UserStatus;
    auth_epoch: number;
    mfa_enabled: boolean;
  }>(
    `SELECT
       i."id"::text,
       i."user_id"::text,
       u."role",
       u."status",
       u."auth_epoch",
       EXISTS (
         SELECT 1 FROM "mfa_factors" m
         WHERE m."user_id" = u."id" AND m."enabled_at" IS NOT NULL
       ) AS mfa_enabled
     FROM "identities" i
     INNER JOIN "users" u ON u."id" = i."user_id"
     WHERE i."provider" = $1 AND i."subject" = $2`,
    [input.provider, cleanSubject],
  );
  const existing = existingIdentityRes.rows[0] ?? null;

  // ---------- 1. intent = reauth ----------
  if (input.intent === "reauth") {
    if (!input.expectedUserId) {
      throw new AppError("UNAUTHORIZED", { message: "请先登录当前账号" });
    }
    if (!existing || existing.user_id !== input.expectedUserId) {
      throw new AppError("FORBIDDEN", {
        message: "用于重新验证的第三方身份与当前账号不匹配",
      });
    }
    const proof = generateToken(32);
    const proofDigest = hashToken(proof);
    const expiresAt = new Date(now.getTime() + REAUTH_PROOF_TTL_MS);
    await db.query(
      `INSERT INTO "auth_challenges"
         ("digest", "kind", "user_id", "browser_hash", "epoch", "expires_at", "created_at", "updated_at")
       VALUES ($1, 'reauth_proof', $2, $3, $4, $5, $6, $6)`,
      [proofDigest, input.expectedUserId, input.browserHash, existing.auth_epoch, expiresAt, now],
    );
    return { next: "reauth", proof, userId: input.expectedUserId };
  }

  // ---------- 2. intent = link ----------
  if (input.intent === "link") {
    if (!input.expectedUserId) {
      throw new AppError("UNAUTHORIZED", { message: "绑定第三方账号前请先登录" });
    }
    if (!input.sessionRecentlyElevated) {
      throw new AppError("REAUTH_REQUIRED", {
        message: "绑定第三方账号需要 5 分钟内完成近期认证",
      });
    }
    if (existing) {
      if (existing.user_id !== input.expectedUserId) {
        throw new AppError("IDENTITY_CONFLICT", {
          message: "该第三方身份已绑定其他账号，不可重复绑定或转移",
        });
      }
      return {
        next: "done",
        intent: "link",
        alreadyLinked: true,
        redirect: "/settings/security",
      };
    }

    const challengeId = generateToken(24);
    const digest = hashToken(challengeId);
    const expiresAt = new Date(now.getTime() + LINK_CONFIRM_TTL_MS);
    const sealed = encryptChallengeJson(
      {
        provider: input.provider,
        subject: cleanSubject,
        maskedEmail: maskEmail(input.email),
      },
      `auth_challenge:link:${input.expectedUserId}`,
    );

    await db.query(
      `INSERT INTO "auth_challenges"
         ("digest", "kind", "user_id", "browser_hash", "sealed_payload", "expires_at", "created_at", "updated_at")
       VALUES ($1, 'oauth_link_confirm', $2, $3, $4, $5, $6, $6)`,
      [digest, input.expectedUserId, input.browserHash, sealed, expiresAt, now],
    );

    return {
      next: "link",
      challengeId,
      provider: input.provider,
      maskedEmail: maskEmail(input.email),
    };
  }

  // ---------- 3. intent = login / One Tap ----------
  if (existing) {
    if (existing.status === "erased" || existing.status === "closing") {
      throw new AppError("UNAUTHORIZED", { message: "账号不存在或已注销" });
    }
    if (existing.status === "banned") {
      throw new AppError("ACCOUNT_RESTRICTED", { message: "当前账号已被封禁" });
    }

    // 管理员或已开启 TOTP 用户必须先经过 5 分钟受限二步挑战，绝不跳过二步发放业务会话
    if (existing.mfa_enabled || isPrivilegedRole(existing.role)) {
      const mfaToken = generateToken(32);
      const challengeId = mfaToken;
      const digest = hashToken(mfaToken);
      const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);
      await db.query(
        `INSERT INTO "auth_challenges"
           ("digest", "kind", "user_id", "browser_hash", "epoch", "expires_at", "created_at", "updated_at")
         VALUES ($1, 'mfa_login', $2, $3, $4, $5, $6, $6)`,
        [digest, existing.user_id, input.browserHash, existing.auth_epoch, expiresAt, now],
      );
      return {
        next: "mfa",
        challengeId,
        mfaToken,
        userId: existing.user_id,
        requiresEnroll: !existing.mfa_enabled,
      };
    }

    const session = await createSession({
      userId: existing.user_id,
      agentLabel: input.agentLabel,
      elevated: false,
      now,
      client: db,
    });
    return {
      next: "done",
      intent: "login",
      session,
      userId: existing.user_id,
      redirect: input.returnTo || "/",
    };
  }

  // 未绑定新身份：先校验统一注册可用性（fail-closed；不影响已有账号登录、link 与 reauth）
  const regAvailability = await evaluateRegistrationAvailability({ pool: db });
  if (!regAvailability.available) {
    return {
      next: "registration_unavailable",
      reason: regAvailability.reason ?? "config_unavailable",
      message: regAvailability.message,
      provider: input.provider,
    };
  }

  // 未绑定新身份：检查邮箱
  const normalized = input.email ? normalizeEmailAddress(input.email) : null;
  const pendingMinutes = input.pendingMinutes ?? DEFAULT_PENDING_MINUTES;
  const expiresAt = new Date(now.getTime() + pendingMinutes * 60_000);
  const bypassEvidence = input.bypassEvidence ?? {};

  // 邮箱缺失或未验证（含非 Gmail 无受信 hd 的 Google 邮箱）-> 签署未验证 pending，走站内补邮挑战
  if (!normalized || !input.emailVerified) {
    const pendingToken = generateToken(32);
    const digest = hashToken(pendingToken);
    const placeholderEmailKey =
      normalized?.emailKey ??
      `unverified:${input.provider}:${hmacDigest(cleanSubject, getChallengeKey()).slice(0, 24)}`;

    await db.query(
      `INSERT INTO "pending_signups"
         ("digest", "email_key", "verified_at", "provider", "subject",
          "browser_hash", "invite_id", "bypass_evidence", "expires_at", "consumed_at", "created_at", "updated_at")
       VALUES ($1, $2, NULL, $3, $4, $5, NULL, $6::jsonb, $7, NULL, $8, $8)`,
      [
        digest,
        placeholderEmailKey,
        input.provider,
        cleanSubject,
        input.browserHash,
        JSON.stringify(bypassEvidence),
        expiresAt,
        now,
      ],
    );

    return {
      next: "verify_email",
      pendingToken,
      needsEmail: !normalized,
      maskedEmail: normalized ? maskEmail(normalized.deliveryEmail) : null,
    };
  }

  // 检查是否撞站内已有邮箱：严禁仅凭同邮箱自动合并！
  const collideRes = await db.query<{ id: string }>(
    `SELECT "id"::text FROM "users" WHERE "email_key" = $1 LIMIT 1`,
    [normalized.emailKey],
  );
  if (collideRes.rows[0]) {
    return {
      next: "login",
      conflict: "email_exists",
      provider: input.provider,
      message: "该邮箱已关联现有账号。为保护账号安全，请先登录原账号，再前往安全设置绑定此第三方身份。",
    };
  }

  // 全新已验证邮箱 -> 创建 pending_signups，绝不提前创建 users 行
  const pendingToken = generateToken(32);
  const digest = hashToken(pendingToken);
  await db.query(
    `INSERT INTO "pending_signups"
       ("digest", "email_key", "verified_at", "provider", "subject",
        "browser_hash", "invite_id", "bypass_evidence", "expires_at", "consumed_at", "created_at", "updated_at")
     VALUES ($1, $2, $3, $4, $5, $6, NULL, $7::jsonb, $8, NULL, $3, $3)`,
    [
      digest,
      normalized.emailKey,
      now,
      input.provider,
      cleanSubject,
      input.browserHash,
      JSON.stringify(bypassEvidence),
      expiresAt,
    ],
  );

  return {
    next: "complete_signup",
    pendingToken,
    maskedEmail: maskEmail(normalized.deliveryEmail),
    suggestedUsername: suggestUsername(input.displayNameHint ?? normalized.deliveryEmail),
    bypassEvidence,
  };
}

// ==================== 挑战密文辅助 ====================

function getChallengeKey(): string {
  return process.env.SESSION_PEPPER?.trim() || process.env.CSRF_SECRET?.trim() || "openforum-dev-pepper";
}

export function encryptChallengeJson(payload: Record<string, unknown>, aad: string): string {
  return encryptEnvelope(JSON.stringify(payload), aad).envelope;
}

export function decryptChallengeJson<T extends Record<string, unknown>>(
  envelope: string,
  aad: string,
): T {
  const plaintext = decryptEnvelope(envelope, aad);
  return JSON.parse(plaintext) as T;
}

export async function consumeLinkChallengePreview(params: {
  challengeId: string;
  userId: string;
  browserHash?: string | null;
  now?: Date;
}): Promise<{ provider: AuthProvider; maskedEmail: string; expiresAt: Date } | null> {
  if (!params.challengeId || params.challengeId.length < 16) return null;
  const db = getAppPool();
  const now = params.now ?? new Date();
  const digest = hashToken(params.challengeId);

  const res = await db.query<{
    sealed_payload: string | null;
    browser_hash: string | null;
    expires_at: Date;
    consumed_at: Date | null;
  }>(
    `SELECT "sealed_payload", "browser_hash", "expires_at", "consumed_at"
     FROM "auth_challenges"
     WHERE "digest" = $1
       AND "kind" = 'oauth_link_confirm'
       AND "user_id" = $2`,
    [digest, params.userId],
  );
  const row = res.rows[0];
  if (!row || row.consumed_at !== null || row.expires_at.getTime() <= now.getTime()) {
    return null;
  }
  if (params.browserHash && row.browser_hash && row.browser_hash !== params.browserHash) {
    return null;
  }
  if (!row.sealed_payload) return null;
  const payload = decryptChallengeJson<{ provider: AuthProvider; maskedEmail: string }>(
    row.sealed_payload,
    `auth_challenge:link:${params.userId}`,
  );
  return {
    provider: payload.provider,
    maskedEmail: payload.maskedEmail,
    expiresAt: row.expires_at,
  };
}
