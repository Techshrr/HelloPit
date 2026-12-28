import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import { generateTopicFeedXml, resolveSiteOrigin } from "@/modules/seo";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const pool = getAppPool();
  const settingsService = new SiteSettingsService(new PgSiteRepository(pool));
  const [siteSec, seoSec] = await Promise.all([
    settingsService.getEffectiveSection("site"),
    settingsService.getEffectiveSection("seo"),
  ]);

  if (!seoSec.values.feed) {
    return new NextResponse("Feed disabled\n", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  }

  const xml = await generateTopicFeedXml({
    pool,
    origin: resolveSiteOrigin(),
    siteName: siteSec.values.name,
    siteDescription: siteSec.values.description,
    sitePublic: siteSec.values.public,
    limit: 20,
  });

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300, must-revalidate",
    },
  });
}
