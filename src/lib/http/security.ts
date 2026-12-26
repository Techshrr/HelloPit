import crypto from "node:crypto";
import { parseTrustedProxies } from "@/lib/env";
import { AppError } from "./errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 精确校验写请求的 Origin 与 Fetch Metadata（防跨站请求伪造）。
 */
export function validateOriginAndFetchMetadata(
  request: Request,
  appUrl: string,
): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return;

  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(appUrl).origin;
  } catch {
    throw new AppError("INTERNAL_ERROR", {
      message: "站点 APP_URL 配置无效",
    });
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new AppError("ORIGIN_INVALID", {
      message: "拒绝跨站写入请求",
    });
  }

  const origin = request.headers.get("origin")?.trim();
  if (origin) {
    if (origin !== expectedOrigin) {
      throw new AppError("ORIGIN_INVALID", {
        message: "Origin 与站点源站不匹配",
      });
    }
    return;
  }

  const referer = request.headers.get("referer")?.trim();
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (refOrigin === expectedOrigin) return;
    } catch {
      // Fall through to rejection below
    }
    throw new AppError("ORIGIN_INVALID", {
      message: "Referer 与站点源站不匹配",
    });
  }

  throw new AppError("ORIGIN_INVALID", {
    message: "写请求必须携带同源 Origin 或 Referer",
  });
}

/**
 * 生成绑定会话标识（或匿名标识）的签名 CSRF 令牌。
 */
export function createCsrfToken(secret: string, subject = "anon"): string {
  const nonce = crypto.randomBytes(16).toString("base64url");
  const payload = `${nonce}.${subject}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${nonce}.${sig}`;
}

/**
 * 校验双提交 CSRF（Cookie 与 Header/表单字段一致，且 HMAC 签名有效）。
 */
export function verifyCsrfToken(params: {
  secret: string;
  headerToken: string | null | undefined;
  cookieToken: string | null | undefined;
  subject?: string;
}): void {
  const headerToken = params.headerToken?.trim() ?? "";
  const cookieToken = params.cookieToken?.trim() ?? "";
  if (!headerToken || !cookieToken) {
    throw new AppError("CSRF_INVALID");
  }
  if (!safeEqual(headerToken, cookieToken)) {
    throw new AppError("CSRF_INVALID");
  }

  const parts = headerToken.split(".");
  if (parts.length !== 2) {
    throw new AppError("CSRF_INVALID");
  }
  const [nonce, sig] = parts;
  if (!nonce || !sig) {
    throw new AppError("CSRF_INVALID");
  }

  const subject = params.subject ?? "anon";
  const expectedSig = crypto
    .createHmac("sha256", params.secret)
    .update(`${nonce}.${subject}`)
    .digest("base64url");

  if (!safeEqual(sig, expectedSig)) {
    throw new AppError("CSRF_INVALID");
  }
}

const DISALLOWED_RETURN_PREFIXES = ["/jump", "/api/", "/auth/logout"];

/**
 * 安全 returnTo 白名单校验：仅允许本站单一斜杠开头的相对路径，防开放跳转。
 */
export function sanitizeReturnTo(
  candidate: string | null | undefined,
  fallback = "/",
): string {
  if (!candidate) return fallback;
  const raw = candidate.trim();
  if (raw.length === 0 || raw.length > 512) return fallback;

  // 拒绝控制字符与反斜杠（防止 /\evil.com 浏览器归一为 //evil.com）
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return fallback;

  // 必须以单个 '/' 开头，禁止协议相对 '//'
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;

  // 拒绝编码绕过（如 %2f%2f 或 %5c）
  const lowered = raw.toLowerCase();
  if (lowered.includes("%5c") || lowered.startsWith("/%2f")) return fallback;

  try {
    const sentinel = "https://openforum.invalid";
    const parsed = new URL(raw, sentinel);
    if (parsed.origin !== sentinel) return fallback;
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return fallback;
    }
    if (
      DISALLOWED_RETURN_PREFIXES.some((prefix) => {
        if (prefix.endsWith("/")) {
          return parsed.pathname.startsWith(prefix);
        }
        return (
          parsed.pathname === prefix ||
          parsed.pathname.startsWith(`${prefix}/`)
        );
      })
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * 解析带引号的 If-Match 版本头（docs/13：缺失 428，冲突 409）。
 */
export function parseIfMatch(headerValue: string | null | undefined): number {
  const raw = headerValue?.trim();
  if (!raw) {
    throw new AppError("PRECONDITION_REQUIRED", {
      message: "缺少带引号的 If-Match 版本号",
    });
  }

  const normalized = raw.startsWith("W/") ? raw.slice(2).trim() : raw;
  const match = /^"(\d+)"$/.exec(normalized);
  if (!match || !match[1]) {
    throw new AppError("VALIDATION_ERROR", {
      message: "If-Match 必须是带引号的正整数版本号，例如 \"3\"",
    });
  }

  const version = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new AppError("VALIDATION_ERROR", {
      message: "If-Match 版本号超出有效范围",
    });
  }
  return version;
}

export function assertIfMatch(
  headerValue: string | null | undefined,
  currentVersion: number,
): number {
  const expected = parseIfMatch(headerValue);
  if (expected !== currentVersion) {
    throw new AppError("VERSION_CONFLICT", {
      details: { currentVersion, expectedVersion: expected },
    });
  }
  return expected;
}

/**
 * 校验 Idempotency-Key 头（docs/20：禁用 X-Idempotency-Key 作为别名）。
 */
export function validateIdempotencyKey(headers: Headers): string {
  if (headers.has("x-idempotency-key")) {
    throw new AppError("VALIDATION_ERROR", {
      message: "不支持 X-Idempotency-Key，请统一使用 Idempotency-Key",
    });
  }
  const key = headers.get("idempotency-key")?.trim();
  if (!key) {
    throw new AppError("VALIDATION_ERROR", {
      message: "写请求必须携带 Idempotency-Key 请求头",
    });
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError("VALIDATION_ERROR", {
      message: "Idempotency-Key 格式无效（仅限 8–128 位字母、数字、._:-）",
    });
  }
  return key;
}

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  return trimmed;
}

/**
 * 仅在直连对端位于 TRUSTED_PROXIES 白名单时信任 X-Forwarded-For，
 * 从右向左跳过受信任代理节点，取第一个非受信任 IP。
 */
export function extractClientIp(
  request: Request,
  options: { remoteAddress?: string | null; trustedProxies?: string[] } = {},
): string {
  const trusted = new Set(
    (options.trustedProxies ?? parseTrustedProxies()).map(normalizeIp),
  );
  const direct = options.remoteAddress ? normalizeIp(options.remoteAddress) : null;

  if (direct && !trusted.has(direct)) {
    return direct;
  }

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded && (direct ? trusted.has(direct) : trusted.size > 0)) {
    const chain = forwarded
      .split(",")
      .map(normalizeIp)
      .filter((entry) => entry.length > 0);
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const hop = chain[i];
      if (hop && !trusted.has(hop)) {
        return hop;
      }
    }
    const leftmost = chain[0];
    if (leftmost) return leftmost;
  }

  return direct ?? "127.0.0.1";
}
