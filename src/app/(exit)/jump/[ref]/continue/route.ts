import crypto from "node:crypto";
import { hashToken } from "@/lib/crypto";
import { validateOriginAndFetchMetadata } from "@/lib/http/security";
import {
  getBrowserHash,
  getCurrentSessionFromRequest,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  OUTBOUND_SECURITY_HEADERS,
  confirmOutboundContinue,
} from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getCsrfSecret(): string {
  const secret =
    process.env.CSRF_SECRET?.trim() ||
    process.env.SESSION_PEPPER?.trim() ||
    process.env.APP_ENCRYPTION_KEY?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("缺少 CSRF 签名密钥配置（CSRF_SECRET / SESSION_PEPPER / APP_ENCRYPTION_KEY）");
  }
  return secret;
}

function verifyHiddenCsrf(token: string, subject: string): boolean {
  const parts = token.trim().split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [nonce, sig] = parts;
  const expected = crypto
    .createHmac("sha256", getCsrfSecret())
    .update(`${nonce}.${subject}`)
    .digest("base64url");
  const bufA = Buffer.from(sig, "utf8");
  const bufB = Buffer.from(expected, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlErrorResponse(params: {
  status: number;
  title: string;
  message: string;
  backHref: string;
  backLabel: string;
  hostAscii?: string;
}): Response {
  const hostBlock = params.hostAscii
    ? `<p style="font-family:monospace;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;background:#f8fafc;word-break:break-all;margin:0 0 16px"><bdi>${escapeHtml(params.hostAscii)}</bdi></p>`
    : "";
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta name="robots" content="noindex,nofollow,noarchive" />
<title>${escapeHtml(params.title)}</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:12vh 16px 32px">
<main style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:24px">
<h1 style="font-size:20px;margin:0 0 8px">${escapeHtml(params.title)}</h1>
<p style="font-size:14px;color:#475569;line-height:1.6;margin:0 0 16px">${escapeHtml(params.message)}</p>
${hostBlock}
<a href="${escapeHtml(params.backHref)}" style="display:inline-flex;min-height:44px;align-items:center;justify-content:center;padding:0 16px;border:1px solid #cbd5e1;border-radius:6px;color:#0f172a;text-decoration:none;font-size:14px">${escapeHtml(params.backLabel)}</a>
</main>
</body>
</html>`;

  return new Response(html, {
    status: params.status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...OUTBOUND_SECURITY_HEADERS,
    },
  });
}

function methodNotAllowed(): Response {
  return htmlErrorResponse({
    status: 405,
    title: "不支持的请求方法",
    message: "请通过确认页表单按钮提交继续访问请求。",
    backHref: "/",
    backLabel: "返回首页",
  });
}

export async function GET(): Promise<Response> {
  return methodNotAllowed();
}

export async function HEAD(): Promise<Response> {
  return new Response(null, {
    status: 405,
    headers: OUTBOUND_SECURITY_HEADERS,
  });
}

/**
 * 原生同源 POST `/jump/[ref]/continue`（docs/19, X027, X028, X034）：
 * - 仅接受 application/x-www-form-urlencoded
 * - 校验 Origin/Fetch Metadata、CSRF、5m 绑定一次性挑战、warn 场景 acknowledged=1
 * - 实时重查来源与规则版本；通过返回 303 See Other 到服务端保存的规范 URL
 * - 严格安全响应头（no-store, no-referrer, noindex, nosniff, CSP）
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ ref: string }> },
): Promise<Response> {
  const { ref } = await context.params;
  const appUrl = resolveAppUrl(request);
  const names = resolveAuthCookieNames(appUrl);
  const origin = (() => {
    try {
      return new URL(appUrl).origin;
    } catch {
      return new URL(request.url).origin;
    }
  })();

  try {
    validateOriginAndFetchMetadata(request, appUrl);
  } catch {
    return htmlErrorResponse({
      status: 403,
      title: "请求来源未获授权",
      message: "仅允许从本站外链确认页提交继续访问请求。",
      backHref: `/jump/${encodeURIComponent(ref)}`,
      backLabel: "返回确认页",
    });
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return htmlErrorResponse({
      status: 415,
      title: "不支持的提交格式",
      message: "请从外链确认页使用标准表单提交。",
      backHref: `/jump/${encodeURIComponent(ref)}`,
      backLabel: "返回确认页",
    });
  }

  const rawBody = await request.text();
  const form = new URLSearchParams(rawBody);
  const csrf = form.get("csrf") ?? "";
  const challenge = form.get("challenge") ?? "";
  const acknowledged = form.get("acknowledged");

  const session = await getCurrentSessionFromRequest(request, appUrl);
  const cookieBrowserHash = getBrowserHash(request, names);
  const userAgent = request.headers.get("user-agent") ?? "";
  const bindingHash = cookieBrowserHash ?? hashToken(`jump_ua:${ref}:${userAgent}`);
  const csrfSubject = session
    ? `s:${session.session.id}`
    : cookieBrowserHash
      ? `b:${bindingHash}`
      : `u:${bindingHash}`;

  if (!verifyHiddenCsrf(csrf, csrfSubject)) {
    return htmlErrorResponse({
      status: 403,
      title: "安全校验失败",
      message: "表单安全令牌无效或已过期，请返回确认页刷新后重试。",
      backHref: `/jump/${encodeURIComponent(ref)}`,
      backLabel: "返回确认页",
    });
  }

  const outcome = await confirmOutboundContinue({
    ref,
    challenge,
    browserHash: bindingHash,
    acknowledged,
    origin,
  });

  if (!outcome.ok) {
    const titleMap: Record<string, string> = {
      POLICY_CHANGED: "安全策略已更新",
      LINK_EXPIRED: "链接已失效",
      SOURCE_UNAVAILABLE: "来源内容已不可见",
      ACK_REQUIRED: "请先确认风险提醒",
      POLICY_UNAVAILABLE: "暂时无法核对链接",
    };
    return htmlErrorResponse({
      status: outcome.status,
      title: titleMap[outcome.code] ?? "无法继续访问",
      message: outcome.message,
      backHref: outcome.backHref,
      backLabel: outcome.backLabel,
      hostAscii:
        outcome.code === "POLICY_CHANGED"
          ? outcome.classification?.hostAscii
          : undefined,
    });
  }

  return new Response(null, {
    status: 303,
    headers: {
      Location: outcome.redirectUrl,
      ...OUTBOUND_SECURITY_HEADERS,
    },
  });
}
