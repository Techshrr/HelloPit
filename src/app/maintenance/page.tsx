import type { Metadata } from "next";
import Link from "next/link";
import { Wrench } from "lucide-react";
import { SiteBrand } from "@/ui/brand/SiteBrand";
import { buttonClasses } from "@/ui/primitives/button-styles";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "站点维护中",
  description: "站点正在进行计划维护，请稍后再试",
};

export default async function MaintenancePage() {
  const brand = await getPublicSiteBrand();

  return (
    <main
      id="main-content"
      className="flex min-h-screen flex-col items-center justify-center px-4 py-12"
    >
      <div className="of-panel w-full max-w-[480px] p-7 text-center">
        <div className="mb-5 flex justify-center">
          <SiteBrand
            name={brand.name}
            shortName={brand.shortName}
            logoUrl={brand.logoUrl}
            darkLogoUrl={brand.darkLogoUrl}
            iconUrl={brand.iconUrl}
            brandVersion={brand.brandVersion}
            href={null}
          />
        </div>
        <div
          aria-hidden="true"
          className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
        >
          <Wrench className="h-5 w-5" strokeWidth={1.8} />
        </div>
        <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
          站点正在维护中
        </h1>
        <p className="mt-2.5 mb-0 text-[14px] leading-6 text-[var(--muted)]">
          {brand.name} 正在进行数据库或系统例行维护，期间暂时停止公开访问与写入。请稍后刷新页面重试。
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Link
            href="/"
            className={buttonClasses({ variant: "primary", size: "md" })}
          >
            刷新重试
          </Link>
        </div>
        <p className="mt-5 mb-0 text-[12px] text-[var(--muted)]">
          预计很快恢复；不会影响已发布的内容与账号数据。
        </p>
      </div>
    </main>
  );
}
