import { AppError } from "@/lib/http/errors";

export const SECURE_SESSION_COOKIE = "__Host-of_session";
export const DEV_SESSION_COOKIE = "of_session";

export interface SessionCookiePolicy {
  name: string;
  secure: boolean;
  httpOnly: true;
  sameSite: "lax";
  path: "/";
}

export interface SessionCookiePolicyInput {
  appEnv?: string;
  appUrl?: string;
}

/**
 * 解析会话 Cookie 安全策略：
 * - 生产环境强制 HTTPS 且 host-only `__Host-of_session`（Secure, HttpOnly, SameSite=Lax, Path=/, 无 Domain）。
 * - 非生产环境若 APP_URL 为 https:// 亦启用 `__Host-of_session`；仅本地 HTTP 开发/测试回退 `of_session`。
 */
export function resolveSessionCookiePolicy(
  input: SessionCookiePolicyInput = {},
): SessionCookiePolicy {
  const appEnv = (input.appEnv ?? process.env.APP_ENV ?? "development").trim().toLowerCase();
  const appUrl = (input.appUrl ?? process.env.APP_URL ?? "http://127.0.0.1:3000").trim();

  let isHttps = false;
  try {
    const parsed = new URL(appUrl);
    isHttps = parsed.protocol === "https:";
  } catch {
    throw new AppError("INTERNAL_ERROR", {
      message: "APP_URL 配置无效，无法解析会话 Cookie 策略",
    });
  }

  if (appEnv === "production" && !isHttps) {
    throw new AppError("INTERNAL_ERROR", {
      message: "生产环境必须使用 HTTPS 并启用 __Host-of_session Cookie",
    });
  }

  if (appEnv === "production" || isHttps) {
    return {
      name: SECURE_SESSION_COOKIE,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    };
  }

  return {
    name: DEV_SESSION_COOKIE,
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
  };
}

/**
 * 从 Cookie 请求头字符串解析指定名称的 Cookie 值。
 * 不解码异常字符，拒绝包含空白或控制字符的令牌。
 */
export function parseCookieHeader(
  cookieHeader: string | null | undefined,
): Map<string, string> {
  const jar = new Map<string, string>();
  if (!cookieHeader) return jar;

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    // 同名 Cookie 按首个出现值处理（RFC 6265 §5.4 优先最匹配路径）。
    if (!jar.has(key)) {
      jar.set(key, rawVal);
    }
  }
  return jar;
}

/**
 * 从 Request 或原始 Cookie 头读取当前策略对应的会话令牌。
 * 严格按策略名读取，生产环境绝不回退读取非 __Host- 前缀 Cookie。
 */
export function readSessionCookie(
  source: Request | string | null | undefined,
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): string | null {
  const header =
    source && typeof source === "object" && "headers" in source
      ? source.headers.get("cookie")
      : source;
  const jar = parseCookieHeader(header);
  const value = jar.get(policy.name);
  if (!value || value.length < 16 || value.length > 256) {
    return null;
  }
  // 会话令牌为 base64url 字符集
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  return value;
}

export interface BuildSessionCookieOptions {
  policy?: SessionCookiePolicy;
  expiresAt: Date;
  now?: Date;
}

/**
 * 生成会话 Set-Cookie 响应头值。
 * __Host- 前缀要求禁止 Domain、必须 Path=/ 且 Secure。
 */
export function buildSessionSetCookieHeader(
  rawToken: string,
  options: BuildSessionCookieOptions,
): string {
  if (!rawToken || !/^[A-Za-z0-9_-]{32,256}$/.test(rawToken)) {
    throw new AppError("INTERNAL_ERROR", {
      message: "会话令牌格式无效，拒绝下发 Cookie",
    });
  }
  const policy = options.policy ?? resolveSessionCookiePolicy();
  const now = options.now ?? new Date();
  const maxAge = Math.max(0, Math.floor((options.expiresAt.getTime() - now.getTime()) / 1000));

  const attrs = [
    `${policy.name}=${rawToken}`,
    `Path=${policy.path}`,
    `Max-Age=${maxAge}`,
    `Expires=${options.expiresAt.toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (policy.secure) {
    attrs.push("Secure");
  }
  return attrs.join("; ");
}

/**
 * 生成清除会话 Cookie 的 Set-Cookie 响应头值。
 */
export function buildClearSessionCookieHeader(
  policy: SessionCookiePolicy = resolveSessionCookiePolicy(),
): string {
  const attrs = [
    `${policy.name}=`,
    `Path=${policy.path}`,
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
