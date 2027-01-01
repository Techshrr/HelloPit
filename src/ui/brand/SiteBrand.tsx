"use client";

import * as React from "react";
import Link from "next/link";
import { MessagesSquare } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export interface SiteBrandProps {
  name: string;
  shortName?: string;
  logoUrl?: string | null;
  darkLogoUrl?: string | null;
  iconUrl?: string | null;
  brandVersion?: number;
  /** 显式传入深浅模式（如预览或测试场景）；省略时跟随 CSS data-theme */
  effectiveTheme?: "light" | "dark";
  href?: string | null;
  compact?: boolean;
  className?: string;
}

function appendVersion(url: string, version: number): string {
  const safeVersion = Number.isFinite(version) && version >= 0 ? Math.trunc(version) : 0;
  if (/[?&]v=\d+/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${safeVersion}`;
}

/**
 * 可替换站点品牌组件：
 * - 站名实时排字，绝不烘焙进图标，支持 40 字超长站名安全换行/截断不溢出
 * - 无图标或加载失败时优雅回退默认几何标（MessagesSquare 石板底组合）
 * - 深色模式下无专用 darkLogoUrl 时优先展示文字排字，避免浅底标志反差刺眼
 * - 图标 URL 统一附带版本号查询参数（?v=N）以保证改名/换标后立即失效旧缓存
 */
export function SiteBrand({
  name,
  shortName,
  logoUrl = null,
  darkLogoUrl = null,
  iconUrl = null,
  brandVersion = 0,
  effectiveTheme,
  href = "/",
  compact = false,
  className,
}: SiteBrandProps) {
  const [failedLogoUrl, setFailedLogoUrl] = React.useState<string | null>(null);
  const [failedDarkLogoUrl, setFailedDarkLogoUrl] = React.useState<string | null>(null);
  const [failedIconUrl, setFailedIconUrl] = React.useState<string | null>(null);

  const safeName = name.trim() || "OpenForum";
  const safeShortName = shortName?.trim() || "";
  const resolvedLogo = logoUrl ? appendVersion(logoUrl, brandVersion) : null;
  const resolvedDarkLogo = darkLogoUrl ? appendVersion(darkLogoUrl, brandVersion) : null;
  const resolvedIcon = iconUrl ? appendVersion(iconUrl, brandVersion) : null;

  const logoFailed = Boolean(resolvedLogo && failedLogoUrl === resolvedLogo);
  const darkLogoFailed = Boolean(resolvedDarkLogo && failedDarkLogoUrl === resolvedDarkLogo);
  const iconFailed = Boolean(resolvedIcon && failedIconUrl === resolvedIcon);

  // 若显式指定深色且无专用深色标志，则仅渲染实时文字 + 默认几何标
  const hideLogoInDarkWithoutDedicated =
    effectiveTheme === "dark" && !resolvedDarkLogo;
  const canShowLightLogo = Boolean(
    resolvedLogo && !logoFailed && !hideLogoInDarkWithoutDedicated,
  );
  const canShowDarkLogo = Boolean(resolvedDarkLogo && !darkLogoFailed);
  const showCustomLogo =
    effectiveTheme === "dark"
      ? canShowDarkLogo
      : effectiveTheme === "light"
        ? canShowLightLogo
        : canShowLightLogo || canShowDarkLogo;

  const renderDefaultMark = () => (
    <span
      data-brand-mark="default"
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[7px] bg-[var(--accent)] text-[var(--on)]",
        compact ? "h-7 w-7" : "h-7 w-7 sm:h-8 sm:w-8",
      )}
    >
      <MessagesSquare
        className={compact ? "h-4 w-4" : "h-4 w-4 sm:h-[18px] sm:w-[18px]"}
        strokeWidth={2.1}
        aria-hidden="true"
      />
    </span>
  );

  const renderMark = () => {
    if (resolvedIcon && !iconFailed) {
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={resolvedIcon}
          alt=""
          width={32}
          height={32}
          onError={() => setFailedIconUrl(resolvedIcon)}
          className={cn(
            "shrink-0 rounded-[7px] object-contain",
            compact ? "h-7 w-7" : "h-7 w-7 sm:h-8 sm:w-8",
          )}
        />
      );
    }
    return renderDefaultMark();
  };

  // <420px 紧凑屏优先显示独立标识 + 短名（禁止将站名截成 Op…）；40 字超长站名安全换行不溢出
  const hasDistinctShortName = Boolean(safeShortName && safeShortName !== safeName);
  const renderText = () => (
    <span
      data-brand-name="true"
      title={safeName}
      className={cn(
        "min-w-0 font-bold tracking-[-0.02em] text-[var(--text)]",
        compact
          ? "truncate text-[16px] leading-5"
          : "text-[15px] leading-5 max-[419px]:truncate sm:text-[19px] sm:leading-6 sm:line-clamp-2 sm:[overflow-wrap:anywhere]",
      )}
    >
      {compact ? (
        safeShortName || safeName
      ) : hasDistinctShortName ? (
        <>
          <span className="max-[419px]:hidden">{safeName}</span>
          <span className="hidden max-[419px]:inline">{safeShortName}</span>
        </>
      ) : (
        safeName
      )}
    </span>
  );

  // 自定义横版 Logo（含字标）按原比例显示、不重复渲染站名、不加圆底、不裁切字标
  const customLogoImgClass =
    "h-6 w-auto max-h-[32px] max-w-[116px] object-contain min-[375px]:h-7 min-[375px]:max-w-[144px] sm:h-8 sm:max-w-[168px]";

  const content = showCustomLogo ? (
    <span className="inline-flex min-w-0 items-center">
      {effectiveTheme === "dark" && canShowDarkLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="dark-logo"
          data-brand-logo="dark"
          src={resolvedDarkLogo!}
          alt={safeName}
          loading="eager"
          onError={() => setFailedDarkLogoUrl(resolvedDarkLogo)}
          className={customLogoImgClass}
        />
      ) : effectiveTheme === "light" && canShowLightLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key="light-logo"
          data-brand-logo="light"
          src={resolvedLogo!}
          alt={safeName}
          loading="eager"
          onError={() => setFailedLogoUrl(resolvedLogo)}
          className={customLogoImgClass}
        />
      ) : (
        <>
          {canShowLightLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key="light-logo"
              data-brand-logo="light"
              src={resolvedLogo!}
              alt={safeName}
              loading="eager"
              onError={() => setFailedLogoUrl(resolvedLogo)}
              className={cn(customLogoImgClass, "[html[data-theme=dark]_&]:hidden")}
            />
          ) : (
            <span
              data-brand-light-fallback="true"
              className="inline-flex min-w-0 items-center gap-2 [html[data-theme=dark]_&]:hidden"
            >
              {renderMark()}
              {renderText()}
            </span>
          )}
          {canShowDarkLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key="dark-logo"
              data-brand-logo="dark"
              src={resolvedDarkLogo!}
              alt={safeName}
              loading="eager"
              onError={() => setFailedDarkLogoUrl(resolvedDarkLogo)}
              className={cn("hidden", customLogoImgClass, "[html[data-theme=dark]_&]:block")}
            />
          ) : (
            <span
              data-brand-dark-fallback="true"
              className="hidden min-w-0 items-center gap-2 [html[data-theme=dark]_&]:inline-flex"
            >
              {renderMark()}
              {renderText()}
            </span>
          )}
        </>
      )}
    </span>
  ) : (
    <span
      data-brand-text-mode="true"
      className="inline-flex min-w-0 max-w-full overflow-hidden items-center gap-2"
    >
      {renderMark()}
      {renderText()}
    </span>
  );

  const wrapperClass = cn(
    "inline-flex min-w-0 shrink items-center gap-2 no-underline",
    className,
  );

  if (!href) {
    return <span className={wrapperClass}>{content}</span>;
  }

  return (
    <Link href={href} aria-label={`${safeName} 首页`} className={wrapperClass}>
      {content}
    </Link>
  );
}
