import * as React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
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
  maxWidth?: "sm" | "md";
  className?: string;
  children: React.ReactNode;
}

/**
 * 统一认证页面布局壳：
 * - 复用 SiteBrand，支持长站名、深浅色标志与无图几何标优雅回退
 * - 克制的 1px 细边框面板（复用全站 .of-panel 语义令牌）
 * - 440px 最大宽度，320px / 390px 移动端零横滚
 * - 底部提供清晰的社区条款与隐私入口
 */
export function AuthShell({
  brand,
  title,
  subtitle,
  backHref = "/",
  backLabel = "返回社区",
  alert = null,
  maxWidth = "sm",
  className,
  children,
}: AuthShellProps) {
  return (
    <main
      id="main-content"
      className={cn(
        "mx-auto flex min-h-dvh w-full flex-col justify-center px-4 py-8 sm:px-5 sm:py-10",
        maxWidth === "md" ? "max-w-[480px]" : "max-w-[440px]",
        className,
      )}
    >
      <div className="mb-4 flex min-w-0 items-center justify-between gap-3">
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
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[13px] font-medium text-[var(--muted)] no-underline transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
        >
          <ArrowLeft className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span>{backLabel}</span>
        </Link>
      </div>

      <section
        aria-labelledby="auth-page-title"
        className="of-panel w-full min-w-0 p-5 sm:p-6"
      >
        <header className="mb-5 space-y-1.5">
          <h1
            id="auth-page-title"
            className="m-0 text-[21px] font-semibold leading-7 tracking-[-0.01em] text-[var(--text)] [overflow-wrap:anywhere]"
          >
            {title}
          </h1>
          {subtitle ? (
            <p className="m-0 text-[14px] leading-5 text-[var(--muted)]">
              {subtitle}
            </p>
          ) : null}
        </header>

        {alert ? (
          <div
            role="alert"
            aria-live="polite"
            className="mb-4 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2.5 text-[13px] leading-5 text-[var(--danger)]"
          >
            {alert}
          </div>
        ) : null}

        {children}
      </section>

      <footer className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[12px] text-[var(--muted)]">
        <Link href="/legal/terms" className="no-underline hover:text-[var(--text)] hover:underline">
          服务条款
        </Link>
        <Link href="/legal/privacy" className="no-underline hover:text-[var(--text)] hover:underline">
          隐私政策
        </Link>
        <Link href="/legal/guidelines" className="no-underline hover:text-[var(--text)] hover:underline">
          社区准则
        </Link>
        <Link href="/about" className="no-underline hover:text-[var(--text)] hover:underline">
          关于
        </Link>
      </footer>
    </main>
  );
}
