import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import { getRequestId } from "@/lib/http/response";
import { loadAndRenderTopicOgPng } from "@/modules/seo";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = getRequestId(request);
  const { id } = await context.params;
  const pool = getAppPool();

  const settingsService = new SiteSettingsService(new PgSiteRepository(pool));
  const siteSec = await settingsService.getEffectiveSection("site");

  const png = await loadAndRenderTopicOgPng({
    pool,
    topicId: id,
    siteName: siteSec.values.name,
    sitePublic: siteSec.values.public,
  });

  if (!png) {
    return new NextResponse("Not Found\n", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
        "Cache-Control": "private, no-store",
      },
    });
  }

  return new NextResponse(new Uint8Array(png), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "X-Request-Id": requestId,
      "Cache-Control": "public, max-age=300, must-revalidate",
    },
  });
}
