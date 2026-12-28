import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import { buildRobotsTxt, resolveSiteOrigin } from "@/modules/seo";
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

  const txt = buildRobotsTxt({
    origin: resolveSiteOrigin(),
    sitePublic: siteSec.values.public,
    searchBots: seoSec.values.searchBots,
    trainingBots: seoSec.values.trainingBots,
  });

  return new NextResponse(txt, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300, must-revalidate",
    },
  });
}
