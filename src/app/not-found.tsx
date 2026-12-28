import Link from "next/link";
import { SearchX } from "lucide-react";
import { SiteBrand } from "@/ui/brand/SiteBrand";
import { buttonClasses } from "@/ui/primitives/button-styles";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export default async function NotFoundPage() {
  const brand = await getPublicSiteBrand();

  return (
    <main
      id="main-content"
      className="flex min-h-screen flex-col items-center justify-center px-4 py-12"
    >
      <div className="of-panel w-full max-w-[460px] p-7 text-center">
        <div className="mb-5 flex justify-center">
          <SiteBrand
            name={brand.name}
            shortName={brand.shortName}
            logoUrl={brand.logoUrl}
            darkLogoUrl={brand.darkLogoUrl}
            iconUrl={brand.iconUrl}
            brandVersion={brand.brandVersion}
            href="/"
          />
        </div>
        <div
          aria-hidden="true"
          className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]"
        >
          <SearchX className="h-5 w-5" strokeWidth={1.8} />
        </div>
        <p className="of-num m-0 font-mono text-[13px] font-medium text-[var(--muted)]">
          404
        </p>
        <h1 className="mt-1 mb-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
          页面不存在或无权访问
        </h1>
        <p className="mt-2.5 mb-0 text-[14px] leading-6 text-[var(--muted)]">
          你访问的地址可能已被移除、尚未公开，或者需要登录后查看。
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Link
            href="/"
            className={buttonClasses({ variant: "primary", size: "md" })}
          >
            返回首页
          </Link>
          <Link
            href="/search"
            className={buttonClasses({ variant: "secondary", size: "md" })}
          >
            搜索内容
          </Link>
        </div>
      </div>
    </main>
  );
}
