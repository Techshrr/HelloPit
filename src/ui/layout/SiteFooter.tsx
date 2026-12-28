import * as React from "react";
import Link from "next/link";
import { PluginSlot, type PluginSlotRegistry } from "./PluginSlot";

export interface SiteFooterProps {
  siteName: string;
  icp?: string | null;
  policeRecord?: string | null;
  slotRegistry?: PluginSlotRegistry;
}

/**
 * 全站页脚：使用动态站名，提供关于、开源许可与法律链接占位。
 */
export function SiteFooter({
  siteName,
  icp,
  policeRecord,
  slotRegistry,
}: SiteFooterProps) {
  const safeName = siteName.trim() || "OpenForum";
  return (
    <footer
      className="mt-10 border-t border-[var(--border)] bg-[var(--surface)]/60"
      style={{ paddingBottom: "var(--of-cookie-banner-offset, 0px)" }}
    >
      <PluginSlot name="footer.before" registry={slotRegistry} />
      <div className="of-container flex flex-col items-center justify-between gap-3 py-6 text-[13px] text-[var(--muted)] sm:flex-row">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 sm:justify-start">
          <span className="font-medium text-[var(--text)] [overflow-wrap:anywhere]">
            {safeName}
          </span>
          {icp ? <span>{icp}</span> : null}
          {policeRecord ? <span>{policeRecord}</span> : null}
        </div>
        <nav
          aria-label="页脚导航"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1"
        >
          <Link href="/about" className="of-hover-link">
            关于
          </Link>
          <Link href="/ruling" className="of-hover-link">
            公开裁决
          </Link>
          <Link href="/legal/terms" className="of-hover-link">
            服务条款
          </Link>
          <Link href="/legal/privacy" className="of-hover-link">
            隐私政策
          </Link>
          <Link href="/credits" className="of-hover-link">
            开源与许可
          </Link>
        </nav>
      </div>
    </footer>
  );
}
