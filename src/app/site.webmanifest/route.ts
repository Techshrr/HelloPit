import { NextResponse } from "next/server";
import { getPublicSiteBrand, withAssetVersion } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

/**
 * 动态生成 Web App Manifest（对齐 DESIGN.md 与 PRODUCT.md）：
 * - 名称与简称实时跟随当前站点配置，严禁写死品牌名
 * - 图标附带版本号参数 ?v=N 并在未制作安全区版本时一律标 purpose: "any"（禁止标 maskable）
 */
export async function GET(): Promise<NextResponse> {
  const brand = await getPublicSiteBrand();
  const v = brand.brandVersion;

  const manifest = {
    name: brand.name,
    short_name: brand.shortName,
    description: brand.description,
    lang: brand.locale,
    display: "browser",
    start_url: "/",
    scope: "/",
    theme_color: "#334155",
    background_color: "#f3f5f7",
    icons: [
      {
        src: withAssetVersion("/icon-192.png", v),
        type: "image/png",
        sizes: "192x192",
        purpose: "any",
      },
      {
        src: withAssetVersion("/icon-512.png", v),
        type: "image/png",
        sizes: "512x512",
        purpose: "any",
      },
    ],
  };

  return NextResponse.json(manifest, {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=60, must-revalidate",
    },
  });
}
