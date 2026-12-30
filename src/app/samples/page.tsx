import type { Metadata } from "next";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { Badge, buttonClasses, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SamplesGalleryClient } from "./SamplesGalleryClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "官方体验示例",
};

export default async function SamplesPage() {
  const [brand, auth] = await Promise.all([getPublicSiteBrand(), getServerSession()]);
  const features = brand.config.features;
  const galleryEnabled = features.workSampleGallery === true;

  return (
    <AppFrame
      brand={brand}
      features={features}
      user={toHeaderUser(auth)}
      activePath="/samples"
    >
      <main id="main-content" className="of-container py-6">
        {!galleryEnabled ? (
          <div className="of-panel">
            <EmptyState
              icon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
              title="官方体验示例页暂未开启"
              description="当前站点已关闭体验示例画廊，你可以返回讨论首页或浏览其他开放页面。"
              action={
                <Link href="/" className={buttonClasses({ variant: "primary", touch: true })}>
                  返回讨论首页
                </Link>
              }
            />
          </div>
        ) : (
          <div className="space-y-5">
            <header className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="m-0 text-[22px] font-semibold leading-7 text-[var(--text)]">
                    官方体验示例
                  </h1>
                  <Badge tone="link">官方示例 · 仅本地运行</Badge>
                </div>
                <p className="m-0 max-w-[680px] text-[14px] leading-6 text-[var(--muted)]">
                  展示四个随站构建发布的受控原创模块，仅供本地功能体验与核验。本页不包含作者账号、模拟评论或任何统计计数，所有模块均在点击后按需加载。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/"
                  className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                >
                  返回讨论
                </Link>
                {features.works === true ? (
                  <Link
                    href="/works"
                    className={buttonClasses({ variant: "secondary", size: "sm", touch: true })}
                  >
                    作品广场
                  </Link>
                ) : null}
              </div>
            </header>

            <SamplesGalleryClient />
          </div>
        )}
      </main>
    </AppFrame>
  );
}
