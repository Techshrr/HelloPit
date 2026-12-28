import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import { generateLlmsTxt, resolveSiteOrigin } from "@/modules/seo";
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

  const body = await generateLlmsTxt({
    pool,
    origin: resolveSiteOrigin(),
    siteName: siteSec.values.name,
    siteDescription: siteSec.values.description,
    sitePublic: siteSec.values.public,
    markdownEnabled: seoSec.values.markdown,
    feedEnabled: seoSec.values.feed,
  });

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300, must-revalidate",
    },
  });
}
