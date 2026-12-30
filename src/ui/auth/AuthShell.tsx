import * as React from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, CheckCircle2 } from "lucide-react";
import { SiteBrand } from "@/ui/brand/SiteBrand";
import type { SiteBrandViewModel } from "@/ui/site-brand-data";
import { cn } from "@/ui/utils/cn";

export interface AuthShellProps {
  brand: SiteBrandViewModel;
  title: string;
  subtitle?: string;
  backHref?: string;
  backLabel?: string;
  alert?: string | null;
  notice?: string | null;
  maxWidth?: "sm" | "md";
  className?: string;
  children: React.ReactNode;
}

/**
 * 统一认证页面布局壳：
 * - 复用 SiteBrand，支持长站名、深浅色标志与无图几何标优雅回退
 * - 克制的 1px 细边框面板 + 轻量偏移阴影，浅暗色高对比度
 * - 440px / 480px 紧凑卡片比例，320px / 390px 移动端留白均衡零横滚
 * - 底部提供清晰的社区条款与隐私入口
 */
export function AuthShell({
  brand,
  title,
  subtitle,
  backHref = "/",
  backLabel = "返回社区",
  alert = null,
  notice = null,
  maxWidth = "sm",
  className,
  children,
}: AuthShellProps) {
  return (
    <main
      id="main-content"
      className={cn(
        "mx-auto flex min-h-dvh w-full flex-col justify-center px-3.5 py-6 sm:px-5 sm:py-10",
        maxWidth === "md" ? "max-w-[480px]" : "max-w-[440px]",
        className,
      )}
    >
      <div className="mb-3.5 flex min-w-0 items-center justify-between gap-2 sm:mb-4 sm:gap-3">
        <SiteBrand
          name={brand.name}
          shortName={brand.shortName}
          logoUrl={brand.logoUrl}
          darkLogoUrl={brand.darkLogoUrl}
          iconUrl={brand.iconUrl}
          brandVersion={brand.brandVersion}
          compact
        />
        <Link
          href={backHref}
          className="of-press of-hover-surface inline-flex min-h-[40px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--muted)] no-underline hover:text-[var(--text)] sm:min-h-[34px] sm:px-2"
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span>{backLabel}</span>
        </Link>
      </div>

      <section
        aria-labelledby="auth-page-title"
        className="of-panel w-full min-w-0 p-4 shadow-[var(--shadow-sm)] sm:p-6"
      >
        <header className="mb-5 space-y-1.5">
          <h1
            id="auth-page-title"
            className="m-0 text-[20px] font-semibold leading-7 tracking-[-0.02em] text-[var(--text)] sm:text-[22px] [overflow-wrap:anywhere]"
          >
            {title}
          </h1>
          {subtitle ? (
            <p className="m-0 text-[13.5px] leading-5 text-[var(--muted)] sm:text-[14px]">
              {subtitle}
            </p>
          ) : null}
        </header>

        {alert ? (
          <div
            role="alert"
            aria-live="polite"
            className="mb-4 flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2.5 text-[13px] leading-5 text-[var(--danger)]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{alert}</span>
          </div>
        ) : null}

        {notice ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-4 flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2.5 text-[13px] leading-5 text-[var(--mod-text)]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{notice}</span>
          </div>
        ) : null}

        <div className="min-w-0">{children}</div>
      </section>

      <footer className="mt-5 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1 text-[12px] text-[var(--muted)] sm:gap-x-4">
        <Link
          href="/legal/terms"
          className="inline-flex min-h-[32px] items-center px-1 no-underline of-hover-link hover:underline"
        >
          服务条款
        </Link>
        <Link
          href="/legal/privacy"
          className="inline-flex min-h-[32px] items-center px-1 no-underline of-hover-link hover:underline"
        >
          隐私政策
        </Link>
        <Link
          href="/legal/guidelines"
          className="inline-flex min-h-[32px] items-center px-1 no-underline of-hover-link hover:underline"
        >
          社区准则
        </Link>
        <Link
          href="/about"
          className="inline-flex min-h-[32px] items-center px-1 no-underline of-hover-link hover:underline"
        >
          关于
        </Link>
      </footer>
    </main>
  );
}
