import crypto from "node:crypto";
import { getAppPool } from "@/db/client";
import { hashToken } from "@/lib/crypto";
import { AppError } from "@/lib/http/errors";
import {
  createCsrfToken,
  extractClientIp,
  sanitizeReturnTo,
  validateOriginAndFetchMetadata,
  verifyCsrfToken,
} from "@/lib/http/security";
import { RateLimiter } from "@/lib/rate-limit";
import {
  authenticateSession,
  type AuthenticatedSession,
} from "./session";
import {
  parseCookieHeader,
  readSessionCookie,
  resolveSessionCookiePolicy,
  type SessionCookiePolicy,
} from "./cookies";

export const SECURE_CSRF_COOKIE = "__Host-of_csrf";
export const DEV_CSRF_COOKIE = "of_csrf";

export const SECURE_BROWSER_COOKIE = "__Host-of_browser";
export const DEV_BROWSER_COOKIE = "of_browser";

export const SECURE_PENDING_COOKIE = "__Host-of_pending";
export const DEV_PENDING_COOKIE = "of_pending";

export const SECURE_INVITE_COOKIE = "__Host-of_invite";
export const DEV_INVITE_COOKIE = "of_invite";

export const SECURE_MFA_COOKIE = "__Host-of_mfa";
export const DEV_MFA_COOKIE = "of_mfa";

export const SECURE_REAUTH_COOKIE = "__Host-of_reauth";
export const DEV_REAUTH_COOKIE = "of_reauth";

/** 默认 Cookie 有效时长 */
export const BROWSER_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const CSRF_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
export const PENDING_COOKIE_MAX_AGE_SECONDS = 15 * 60;
export const INVITE_COOKIE_MAX_AGE_SECONDS = 15 * 60;

export interface CookieNameSet {
  session: SessionCookiePolicy;
  csrf: string;
  browser: string;
  pending: string;
  invite: string;
  mfa: string;
  reauth: string;
  secure: boolean;
}

export function resolveAppUrl(request?: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured;
  if (request) return new URL(request.url).origin;
  return "http://127.0.0.1:3000";
}

export function resolveAuthCookieNames(appUrl?: string): CookieNameSet {
  const session = resolveSessionCookiePolicy({
    appUrl: appUrl ?? process.env.APP_URL ?? "http://127.0.0.1:3000",
  });
  return {
    session,
    csrf: session.secure ? SECURE_CSRF_COOKIE : DEV_CSRF_COOKIE,
    browser: session.secure ? SECURE_BROWSER_COOKIE : DEV_BROWSER_COOKIE,
    pending: session.secure ? SECURE_PENDING_COOKIE : DEV_PENDING_COOKIE,
    invite: session.secure ? SECURE_INVITE_COOKIE : DEV_INVITE_COOKIE,
    mfa: session.secure ? SECURE_MFA_COOKIE : DEV_MFA_COOKIE,
    reauth: session.secure ? SECURE_REAUTH_COOKIE : DEV_REAUTH_COOKIE,
    secure: session.secure,
  };
}

export function buildNamedSetCookieHeader(params: {
  name: string;
  value: string;
  maxAgeSeconds: number;
  secure: boolean;
  httpOnly?: boolean;
  sameSite?: "lax" | "strict";
}): string {
  const sameSite = params.sameSite === "strict" ? "Strict" : "Lax";
  const attrs = [
    `${params.name}=${params.value}`,
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(params.maxAgeSeconds))}`,
    `SameSite=${sameSite}`,
  ];
  if (params.httpOnly !== false) attrs.push("HttpOnly");
  if (params.secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildNamedClearCookieHeader(params: {
  name: string;
  secure: boolean;
  httpOnly?: boolean;
}): string {
  const attrs = [
    `${params.name}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "SameSite=Lax",
  ];
  if (params.httpOnly !== false) attrs.push("HttpOnly");
  if (params.secure) attrs.push("Secure");
  return attrs.join("; ");
}

function getCsrfSecret(): string {
  const secret =
    process.env.CSRF_SECRET?.trim() ||
    process.env.SESSION_PEPPER?.trim() ||
    process.env.APP_ENCRYPTION_KEY?.trim();
  if (!secret || secret.length < 16) {
    throw new AppError("INTERNAL_ERROR", {
      message: "缺少 CSRF 签名密钥配置",
    });
  }
  return secret;
}

export function readCookieValue(
  source: Request | string | null | undefined,
  name: string,
): string | null {
  const header =
    source && typeof source === "object" && "headers" in source
      ? source.headers.get("cookie")
      : source;
  const val = parseCookieHeader(header).get(name);
  if (!val || val.length > 512) return null;
  if (!/^[A-Za-z0-9._-]+$/.test(val)) return null;
  return val;
}

/**
 * 读取或生成匿名浏览器绑定 ID（32 字节 CSPRNG base64url）。
 */
export function ensureBrowserId(
  request: Request,
  names: CookieNameSet,
): { browserId: string; browserHash: string; isNew: boolean } {
  const existing = readCookieValue(request, names.browser);
  if (existing && /^[A-Za-z0-9_-]{32,128}$/.test(existing)) {
    return {
      browserId: existing,
      browserHash: hashToken(`browser:${existing}`),
      isNew: false,
    };
  }
  const browserId = crypto.randomBytes(32).toString("base64url");
  return {
    browserId,
    browserHash: hashToken(`browser:${browserId}`),
    isNew: true,
  };
}

export function getBrowserHash(
  request: Request,
  names: CookieNameSet,
): string | null {
  const existing = readCookieValue(request, names.browser);
  if (!existing || !/^[A-Za-z0-9_-]{32,128}$/.test(existing)) return null;
  return hashToken(`browser:${existing}`);
}

export function csrfSubjectForContext(
  session: AuthenticatedSession | null,
  browserHash: string,
): string {
  return session ? `s:${session.session.id}` : `b:${browserHash}`;
}

export function issueCsrfToken(
  session: AuthenticatedSession | null,
  browserHash: string,
): string {
  return createCsrfToken(getCsrfSecret(), csrfSubjectForContext(session, browserHash));
}

export function readCsrfCookie(request: Request, names: CookieNameSet): string | null {
  return readCookieValue(request, names.csrf);
}

export function readPendingCookie(request: Request, names: CookieNameSet): string | null {
  const raw = readCookieValue(request, names.pending);
  if (!raw || !/^[A-Za-z0-9_-]{32,256}$/.test(raw)) return null;
  return raw;
}

export function readInviteCookie(request: Request, names: CookieNameSet): string | null {
  const raw = readCookieValue(request, names.invite);
  if (!raw || !/^[A-Za-z0-9_-]{32,256}$/.test(raw)) return null;
  return raw;
}

export function readMfaCookie(request: Request, names: CookieNameSet): string | null {
  const raw = readCookieValue(request, names.mfa);
  if (!raw || !/^[A-Za-z0-9_-]{24,256}$/.test(raw)) return null;
  return raw;
}

export function readReauthCookie(request: Request, names: CookieNameSet): string | null {
  const raw = readCookieValue(request, names.reauth);
  if (!raw || !/^[A-Za-z0-9_-]{24,256}$/.test(raw)) return null;
  return raw;
}

export async function getCurrentSessionFromRequest(
  request: Request,
  appUrl?: string,
): Promise<AuthenticatedSession | null> {
  const names = resolveAuthCookieNames(appUrl ?? resolveAppUrl(request));
  const rawToken = readSessionCookie(request, names.session);
  if (!rawToken) return null;
  return authenticateSession(rawToken);
}

export async function requireAuthenticatedSession(
  request: Request,
  options: { requireRecentElevation?: boolean; appUrl?: string } = {},
): Promise<AuthenticatedSession> {
  const session = await getCurrentSessionFromRequest(request, options.appUrl);
  if (!session) {
    throw new AppError("UNAUTHORIZED", { message: "请先登录" });
  }
  if (options.requireRecentElevation && !session.recentlyElevated) {
    throw new AppError("REAUTH_REQUIRED", {
      message: "该敏感操作要求 5 分钟内完成身份再认证",
    });
  }
  return session;
}

/**
 * 读取 JSON 或表单请求体，畸形 JSON 统一抛 400 BAD_REQUEST。
 */
export async function parseRequestBody(
  request: Request,
): Promise<{ data: Record<string, unknown>; isForm: boolean }> {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const text = await request.text();
    const params = new URLSearchParams(text);
    const data: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      data[k] = v;
    }
    return { data, isForm: true };
  }
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const data: Record<string, unknown> = {};
    for (const [k, v] of formData.entries()) {
      if (typeof v === "string") data[k] = v;
    }
    return { data, isForm: true };
  }
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("BAD_REQUEST", { message: "请求体必须是 JSON 对象" });
  }
  return { data: parsed as Record<string, unknown>, isForm: false };
}

/**
 * 统一校验写请求的 Origin/Fetch Metadata 与 CSRF 双提交令牌。
 */
export function assertWriteRequestSecurity(params: {
  request: Request;
  names: CookieNameSet;
  session: AuthenticatedSession | null;
  formCsrfToken?: string | null;
  appUrl?: string;
}): void {
  const appUrl = params.appUrl ?? resolveAppUrl(params.request);
  validateOriginAndFetchMetadata(params.request, appUrl);

  const headerToken =
    params.request.headers.get("x-csrf-token") ??
    params.formCsrfToken ??
    null;
  const cookieToken = readCsrfCookie(params.request, params.names);

  if (params.session) {
    verifyCsrfToken({
      secret: getCsrfSecret(),
      headerToken,
      cookieToken,
      subject: `s:${params.session.session.id}`,
    });
    return;
  }

  const browserHash = getBrowserHash(params.request, params.names);
  if (!browserHash) {
    throw new AppError("CSRF_INVALID", {
      message: "缺少匿名安全上下文，请刷新页面后重试",
    });
  }
  verifyCsrfToken({
    secret: getCsrfSecret(),
    headerToken,
    cookieToken,
    subject: `b:${browserHash}`,
  });
}

let cachedLimiter: RateLimiter | null = null;

/**
 * 获取认证写入限流器（复用 PG rate_windows 兜底，认证写入 fail-closed）。
 */
export function getAuthRateLimiter(): RateLimiter {
  if (!cachedLimiter) {
    cachedLimiter = new RateLimiter({
      pg: getAppPool(),
    });
  }
  return cachedLimiter;
}

export function getClientIpAddress(request: Request): string {
  return extractClientIp(request);
}

export function safeRedirectPath(candidate: string | null | undefined, fallback = "/"): string {
  return sanitizeReturnTo(candidate, fallback);
}

export function appendSetCookies(headers: Headers, cookies: string[]): void {
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
}

export function getSiteContextFallback() {
  return {
    appUrl: resolveAppUrl(),
    siteName: process.env.SITE_NAME?.trim() || "OpenForum",
    contactEmail: process.env.SITE_CONTACT_EMAIL?.trim() || "support@example.invalid",
    timezone: process.env.SITE_TIMEZONE?.trim() || "Asia/Shanghai",
  };
}
