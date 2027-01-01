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
                <p className="m-0 max-w-[700px] text-[14px] leading-6 text-[var(--muted)]">
                  这里收录了由本站官方维护的四款互动体验示例，点开任意卡片即可直接在浏览器里动手试用，了解站内受控作品的互动方式与反馈引用流程。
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

            <section
              aria-label="示例来源与隐私安全说明"
              className="of-panel grid gap-3 p-4 text-[12.5px] leading-5 text-[var(--muted)] sm:grid-cols-3"
            >
              <div>
                <div className="font-semibold text-[var(--text)]">官方示例来源</div>
                <p className="mt-1 mb-0">
                  全部模块均由站点官方随站构建发布，不关联个人账号，也不含模拟评论或虚假互动计数。
                </p>
              </div>
              <div>
                <div className="font-semibold text-[var(--text)]">内存保存范围</div>
                <p className="mt-1 mb-0">
                  你在示例中的体验记录仅暂存在当前标签页内存（最多 3 条），刷新或关闭页面即清空，不会上传服务器。
                </p>
              </div>
              <div>
                <div className="font-semibold text-[var(--text)]">外站检测状态说明</div>
                <p className="mt-1 mb-0">
                  本页示例均在本地运行、不跳转外部网站；社区中带外部链接的作品需经离站确认页，若未接入外部信誉检测将如实标注「未进行外部信誉检测」。
                </p>
              </div>
            </section>

            <SamplesGalleryClient />
          </div>
        )}
      </main>
    </AppFrame>
  );
}
