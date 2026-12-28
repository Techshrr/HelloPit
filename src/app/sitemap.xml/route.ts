import { NextResponse } from "next/server";
import { getAppPool } from "@/db/client";
import {
  generateSitemapIndexXml,
  generateSitemapShardXml,
  resolveSiteOrigin,
  type SitemapShardType,
} from "@/modules/seo";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isValidShardType(raw: string | null): raw is SitemapShardType {
  return raw === "site" || raw === "categories" || raw === "topics";
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const typeParam = url.searchParams.get("type");
  const pageParam = url.searchParams.get("page");
  const pool = getAppPool();

  const settingsService = new SiteSettingsService(new PgSiteRepository(pool));
  const siteSec = await settingsService.getEffectiveSection("site");
  const origin = resolveSiteOrigin();

  let xml: string;
  if (typeParam === null) {
    xml = await generateSitemapIndexXml({
      pool,
      origin,
      sitePublic: siteSec.values.public,
    });
  } else {
    if (!isValidShardType(typeParam)) {
      return new NextResponse("Invalid sitemap shard type\n", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    const page = pageParam ? Number.parseInt(pageParam, 10) : 1;
    if (!Number.isInteger(page) || page < 1) {
      return new NextResponse("Invalid sitemap shard page\n", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    xml = await generateSitemapShardXml({
      pool,
      origin,
      sitePublic: siteSec.values.public,
      type: typeParam,
      page,
    });
  }

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300, must-revalidate",
    },
  });
}
