import fs from "node:fs";
import { type NextRequest, NextResponse } from "next/server";
import { isMaintenanceMode } from "@/lib/env";
import {
  appendVaryHeader,
  isMaintenanceBypassPath,
  resolveTopicMarkdownNegotiation,
} from "@/lib/http/proxy-helpers";
import { normalizeRequestId, REQUEST_ID_HEADER } from "@/lib/http/response";

function createCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function isUpdaterMaintenanceFlagActive(): boolean {
  const flagPath = process.env.UPDATER_MAINTENANCE_FILE?.trim();
  if (!flagPath) return false;
  try {
    if (!fs.existsSync(flagPath)) return false;
    const raw = JSON.parse(fs.readFileSync(flagPath, "utf8")) as { enabled?: unknown };
    return raw?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * Next.js 16 请求代理入口（替代旧版 middleware.ts）：
 * 1. 生成/透传 X-Request-Id；
 * 2. 维护模式（env 或 UPDATER_MAINTENANCE_FILE 标志文件）返回 503 MAINTENANCE_MODE + Retry-After: 15；
 * 3. 处理 /t/{id}.md 与首选 Accept: text/markdown 的内容协商并保留/追加 Vary: Accept；
 * 4. 为 /jump 与 /jump/[ref] 独立外链页统一下发严格安全响应头与每请求 nonce。
 */
export function proxy(request: NextRequest): NextResponse {
  const requestId = normalizeRequestId(request.headers.get(REQUEST_ID_HEADER));
  const { pathname, searchParams } = request.nextUrl;

  if ((isMaintenanceMode() || isUpdaterMaintenanceFlagActive()) && !isMaintenanceBypassPath(pathname)) {
    const isApi = pathname.startsWith("/api/");
    const headers = new Headers({
      "X-Request-Id": requestId,
      "Retry-After": "15",
      "Cache-Control": "private, no-store",
    });

    if (isApi) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "MAINTENANCE_MODE",
            message: "站点正在维护中，请稍后重试",
            requestId,
          },
        },
        { status: 503, headers },
      );
    }

    headers.set("Content-Type", "text/plain; charset=utf-8");
    return new NextResponse("站点正在维护中，请稍后重试。\n", {
      status: 503,
      headers,
    });
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("X-Request-Id", requestId);

  const isExitPage =
    (pathname === "/jump" || pathname.startsWith("/jump/")) &&
    !pathname.endsWith("/continue");
  const exitNonce = isExitPage ? createCspNonce() : null;
  if (exitNonce) {
    requestHeaders.set("x-nonce", exitNonce);
  }

  const negotiation = resolveTopicMarkdownNegotiation({
    method: request.method,
    pathname,
    headers: request.headers,
    searchParams,
  });

  let response: NextResponse;
  if (negotiation.rewritePath) {
    const targetUrl = request.nextUrl.clone();
    targetUrl.pathname = negotiation.rewritePath;
    response = NextResponse.rewrite(targetUrl, {
      request: { headers: requestHeaders },
    });
  } else {
    response = NextResponse.next({
      request: { headers: requestHeaders },
    });
  }

  response.headers.set("X-Request-Id", requestId);
  if (negotiation.appendVaryAccept) {
    appendVaryHeader(response.headers, "Accept");
  }
  if (exitNonce) {
    response.headers.set("Cache-Control", "private, no-store");
    // 确认页须用 same-origin 以便同源表单 POST /continue 与举报请求携带真实 Origin（/continue 303 响应仍保持 no-referrer）
    response.headers.set("Referrer-Policy", "same-origin");
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set(
      "Content-Security-Policy",
      `default-src 'self'; script-src 'self' 'nonce-${exitNonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`,
    );
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
