import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import { appendVaryHeader } from "@/lib/http/proxy-helpers";
import { getRequestId } from "@/lib/http/response";
import { loadPublicTopicMarkdown, resolveSiteOrigin } from "@/modules/seo";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function buildMarkdownResponseHeaders(requestId: string, existingVary?: string | null): Headers {
  const headers = new Headers({
    "Content-Type": "text/markdown; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Request-Id": requestId,
    "Cache-Control": "public, max-age=60, must-revalidate",
  });
  if (existingVary) {
    headers.set("Vary", existingVary);
  }
  appendVaryHeader(headers, "Accept");
  return headers;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(request);
  const { id } = await context.params;
  const incomingVary = request.headers.get("x-original-vary");

  const pool = getAppPool();
  const settingsService = new SiteSettingsService(new PgSiteRepository(pool));
  const [siteSec, seoSec] = await Promise.all([
    settingsService.getEffectiveSection("site"),
    settingsService.getEffectiveSection("seo"),
  ]);

  if (!seoSec.values.markdown || !siteSec.values.public) {
    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
      "Cache-Control": "private, no-store",
    });
    if (incomingVary) headers.set("Vary", incomingVary);
    appendVaryHeader(headers, "Accept");
    return new NextResponse("Not Found\n", { status: 404, headers });
  }

  const origin = resolveSiteOrigin();
  const markdown = await loadPublicTopicMarkdown({
    pool,
    topicId: id,
    origin,
    sitePublic: siteSec.values.public,
  });

  if (markdown === null) {
    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
      "Cache-Control": "private, no-store",
    });
    if (incomingVary) headers.set("Vary", incomingVary);
    appendVaryHeader(headers, "Accept");
    return new NextResponse("Not Found\n", { status: 404, headers });
  }

  const headers = buildMarkdownResponseHeaders(requestId, incomingVary);
  return new NextResponse(markdown, {
    status: 200,
    headers,
  });
}
