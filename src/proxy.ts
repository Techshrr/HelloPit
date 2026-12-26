import { type NextRequest, NextResponse } from "next/server";
import { isMaintenanceMode } from "@/lib/env";
import {
  appendVaryHeader,
  isMaintenanceBypassPath,
  resolveTopicMarkdownNegotiation,
} from "@/lib/http/proxy-helpers";
import { normalizeRequestId, REQUEST_ID_HEADER } from "@/lib/http/response";

/**
 * Next.js 16 请求代理入口（替代旧版 middleware.ts）：
 * 1. 生成/透传 X-Request-Id；
 * 2. 维护模式返回 503 MAINTENANCE_MODE + Retry-After: 15（放行探针与升级入口）；
 * 3. 处理 /t/{id}.md 与首选 Accept: text/markdown 的内容协商并保留/追加 Vary: Accept。
 */
export function proxy(request: NextRequest): NextResponse {
  const requestId = normalizeRequestId(request.headers.get(REQUEST_ID_HEADER));
  const { pathname, searchParams } = request.nextUrl;

  if (isMaintenanceMode() && !isMaintenanceBypassPath(pathname)) {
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
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
