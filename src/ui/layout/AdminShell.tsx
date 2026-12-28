"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, Menu, X } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export interface AdminNavItem {
  id: string;
  label: string;
  href: string;
  icon?: React.ReactNode;
  badge?: string | number;
}

export interface AdminNavGroup {
  key: string;
  label: string;
  items: ReadonlyArray<AdminNavItem>;
}

export interface AdminShellProps {
  title?: string;
  navItems?: ReadonlyArray<AdminNavItem>;
  /** 分组导航（优先于平铺 navItems，支持折叠与自动展开当前分组） */
  navGroups?: ReadonlyArray<AdminNavGroup>;
  activeId?: string;
  children: React.ReactNode;
  /** 可选右侧 340px 详情检查面板 */
  sidePanel?: React.ReactNode;
  sidePanelTitle?: string;
  className?: string;
}

/**
 * 后台与工作台布局壳：
 * - 桌面：220 导航 + 弹性主区 + 可选 340 右侧栏
 * - 支持业务分组与折叠，当前激活项所在分组默认展开
 * - 窄屏：导航收起为抽屉，右侧详情转为弹出面板
 */
export function AdminShell({
  title = "工作台",
  navItems = [],
  navGroups,
  activeId,
  children,
  sidePanel,
  sidePanelTitle = "详情",
  className,
}: AdminShellProps) {
  const [drawerOpen, setDrawerOpen] = React.useState(false);

  const activeGroupKey = React.useMemo(() => {
    if (!navGroups || !activeId) return null;
    const hit = navGroups.find((g) => g.items.some((item) => item.id === activeId));
    return hit?.key ?? null;
  }, [navGroups, activeId]);

  const [manualToggle, setManualToggle] = React.useState<{
    activeGroupKey: string | null;
    collapsed: Record<string, boolean>;
  }>({ activeGroupKey, collapsed: {} });

  const effectiveCollapsed = React.useMemo(() => {
    const base = manualToggle.collapsed;
    // 当路由切换到新的分组时，自动展开新激活项所在分组，无需在 effect 内 setState
    if (activeGroupKey && manualToggle.activeGroupKey !== activeGroupKey && base[activeGroupKey]) {
      return { ...base, [activeGroupKey]: false };
    }
    return base;
  }, [activeGroupKey, manualToggle]);

  React.useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  const toggleGroup = (key: string) => {
    setManualToggle((prev) => {
      const base =
        activeGroupKey && prev.activeGroupKey !== activeGroupKey && prev.collapsed[activeGroupKey]
          ? { ...prev.collapsed, [activeGroupKey]: false }
          : prev.collapsed;
      return {
        activeGroupKey,
        collapsed: { ...base, [key]: !base[key] },
      };
    });
  };

  const renderItem = (item: AdminNavItem, onSelect?: () => void) => {
    const active = activeId === item.id;
    return (
      <Link
        key={item.id}
        href={item.href}
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        className={cn(
          "of-press flex items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[14px] leading-5",
          active
            ? "border border-[var(--border)] bg-[var(--surface)] font-semibold text-[var(--text)] shadow-xs"
            : "border border-transparent text-[var(--text)] of-hover-surface",
        )}
      >
        {item.icon ? (
          <span
            aria-hidden="true"
            className={cn(
              "shrink-0",
              active ? "text-[var(--accent)]" : "text-[var(--muted)]",
            )}
          >
            {item.icon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.badge !== undefined ? (
          <span className="of-num rounded-[4px] bg-[var(--soft)] px-1.5 py-0.5 text-[12px] text-[var(--muted)]">
            {item.badge}
          </span>
        ) : null}
      </Link>
    );
  };

  const renderNav = (onSelect?: () => void, idPrefix = "desktop") => {
    if (navGroups && navGroups.length > 0) {
      return (
        <div className="space-y-3">
          {navGroups.map((group) => {
            const isCollapsed = Boolean(effectiveCollapsed[group.key]);
            const panelId = `admin-nav-${idPrefix}-${group.key}`;
            return (
              <div key={group.key} className="space-y-0.5">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.key)}
                  className="of-hover-surface flex w-full items-center justify-between rounded-[var(--radius-control)] px-3 py-1.5 text-left text-[12px] font-semibold tracking-wide text-[var(--muted)] cursor-pointer"
                >
                  <span>{group.label}</span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 transition-transform duration-150",
                      isCollapsed ? "-rotate-90" : "rotate-0",
                    )}
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>
                <div id={panelId} hidden={isCollapsed} className="space-y-0.5">
                  {group.items.map((item) => renderItem(item, onSelect))}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    return <div className="space-y-0.5">{navItems.map((item) => renderItem(item, onSelect))}</div>;
  };

  return (
    <div className={cn("of-container py-4 min-[850px]:py-6", className)}>
      {/* 移动端导航条 */}
      <div className="mb-3 flex items-center justify-between gap-2 min-[850px]:hidden">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-label="打开工作台导航"
          className="of-press inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[14px] font-medium text-[var(--text)] cursor-pointer"
        >
          <Menu className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>{title}</span>
        </button>
      </div>

      {drawerOpen ? (
        <div
          className="fixed inset-0 z-50 flex min-[850px]:hidden"
          role="presentation"
        >
          <div
            className="of-dialog-backdrop fixed inset-0 bg-slate-950/45"
            aria-hidden="true"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`${title}导航`}
            className="of-drawer-left relative z-10 flex h-full w-[min(272px,82vw)] flex-col overflow-y-auto border-r border-[var(--border)] bg-[var(--bg)] p-4 shadow-lg"
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[15px] font-semibold text-[var(--text)]">
                {title}
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="关闭工作台导航"
                title="关闭"
                className="of-press inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer"
              >
                <X className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
            <nav aria-label={`${title}菜单`}>
              {renderNav(() => setDrawerOpen(false), "drawer")}
            </nav>
          </aside>
        </div>
      ) : null}

      <div
        className="of-admin-grid"
        data-has-side={sidePanel ? "true" : "false"}
      >
        <nav
          aria-label={`${title}菜单`}
          className="hidden min-[850px]:block sticky top-[88px] max-h-[calc(100vh-112px)] overflow-y-auto pr-1"
        >
          {renderNav(undefined, "desktop")}
        </nav>

        <main id="main-content" className="min-w-0">
          {children}
        </main>

        {sidePanel ? (
          <aside
            aria-label={sidePanelTitle}
            className="of-panel min-w-0 p-5 min-[1200px]:sticky min-[1200px]:top-[88px]"
          >
            {sidePanel}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
