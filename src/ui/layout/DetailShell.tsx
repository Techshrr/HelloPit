"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/ui/utils/cn";
import { PluginSlot, type PluginSlotRegistry } from "./PluginSlot";

export interface TocItem {
  id: string;
  label: string;
  level?: 2 | 3;
}

export interface DetailShellProps {
  children: React.ReactNode;
  toc?: ReadonlyArray<TocItem>;
  activeTocId?: string;
  asideExtra?: React.ReactNode;
  slotRegistry?: PluginSlotRegistry;
  className?: string;
}

/**
 * 详情页布局壳：760 正文 + 236 吸顶目录；窄屏目录折叠为可展开摘要面板。
 */
export function DetailShell({
  children,
  toc = [],
  activeTocId,
  asideExtra,
  slotRegistry,
  className,
}: DetailShellProps) {
  const renderTocLinks = () => (
    <ul className="m-0 list-none space-y-1 p-0">
      {toc.map((item) => {
        const active = activeTocId === item.id;
        return (
          <li key={item.id}>
            <a
              href={`#${encodeURIComponent(item.id)}`}
              aria-current={active ? "location" : undefined}
              className={cn(
                "block rounded-[6px] py-1.5 text-[13px] leading-5 of-hover-link",
                item.level === 3 ? "pl-5 pr-2" : "px-2",
                active
                  ? "bg-[var(--soft)] font-semibold text-[var(--link)]"
                  : "text-[var(--muted)]",
              )}
            >
              {item.label}
            </a>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className={cn("of-container py-4 lg:py-6", className)}>
      <div className="of-detail-grid">
        <main id="main-content" className="min-w-0 space-y-4">
          {/* 窄屏折叠目录 */}
          {toc.length > 0 ? (
            <details className="of-panel group lg:hidden">
              <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-[14px] font-medium text-[var(--text)] list-none">
                <span>本帖目录（{toc.length}）</span>
                <ChevronDown
                  className="h-4 w-4 text-[var(--muted)] transition-transform duration-150 group-open:rotate-180"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </summary>
              <nav
                aria-label="本帖目录"
                className="border-t border-[var(--border)] px-3 py-2"
              >
                {renderTocLinks()}
              </nav>
            </details>
          ) : null}

          {children}
          <PluginSlot name="topic.afterBody" registry={slotRegistry} />
        </main>

        {/* 桌面吸顶目录栏 */}
        <aside className="hidden min-w-0 space-y-4 lg:block sticky top-[88px]">
          {toc.length > 0 ? (
            <nav
              aria-label="本帖目录"
              className="of-panel p-4"
            >
              <h2 className="mt-0 mb-2.5 px-2 text-[13px] font-semibold text-[var(--text)]">
                本帖目录
              </h2>
              {renderTocLinks()}
            </nav>
          ) : null}
          {asideExtra}
        </aside>
      </div>
    </div>
  );
}
