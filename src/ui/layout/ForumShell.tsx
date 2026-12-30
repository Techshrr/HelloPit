"use client";

import * as React from "react";
import Link from "next/link";
import {
  Award,
  CalendarCheck,
  ChartNoAxesColumn,
  Gift,
  ListChecks,
  Search,
  SlidersHorizontal,
  Ticket,
  X,
} from "lucide-react";
import { cn } from "@/ui/utils/cn";
import { useAppearance } from "./AppearanceProvider";
import { PluginSlot, type PluginSlotRegistry } from "./PluginSlot";
import type { PublicFeatureFlags } from "./SiteHeader";

const MOBILE_COMMUNITY_LINKS = [
  { href: "/growth", label: "成长中心", Icon: Award, feature: "growth" as const },
  { href: "/check-in", label: "每日签到", Icon: CalendarCheck, feature: "checkin" as const },
  { href: "/tasks", label: "任务中心", Icon: ListChecks, feature: "tasks" as const },
  { href: "/rankings", label: "社区榜单", Icon: ChartNoAxesColumn, feature: "rankings" as const },
  { href: "/giveaways", label: "活动抽奖", Icon: Ticket, feature: "giveaways" as const },
  { href: "/me/giveaways", label: "我的奖品", Icon: Gift, feature: "giveaways" as const },
] as const;

export interface ForumCategoryItem {
  slug: string;
  name: string;
  color: string;
  href: string;
}

export interface ForumQuickNavItem {
  id: string;
  label: string;
  href: string;
  icon?: React.ReactNode;
}

export interface ForumShellProps {
  quickNav?: ReadonlyArray<ForumQuickNavItem>;
  categories: ReadonlyArray<ForumCategoryItem>;
  activeKey?: string;
  sidebar?: React.ReactNode;
  children: React.ReactNode;
  mobileDrawerOpen?: boolean;
  onMobileDrawerOpenChange?: (open: boolean) => void;
  slotRegistry?: PluginSlotRegistry;
  /** 公开站点功能开关：未传入或字段为 undefined 时默认展示全部移动抽屉入口 */
  features?: PublicFeatureFlags;
  className?: string;
}

/**
 * 论坛三栏首页布局壳：
 * - >=1100px：左 184 / 中 minmax(0,1fr) / 右 260
 * - 850–1099px：顶部横向分区条 + 主列表 + 右 236
 * - <850px：单栏 + 分区抽屉，右栏移至底部
 */
export function ForumShell({
  quickNav = [],
  categories,
  activeKey = "all",
  sidebar,
  children,
  mobileDrawerOpen = false,
  onMobileDrawerOpenChange,
  slotRegistry,
  features,
  className,
}: ForumShellProps) {
  const { setModalOpen } = useAppearance();
  const closeDrawer = () => onMobileDrawerOpenChange?.(false);

  const visibleMobileCommunityLinks = React.useMemo(
    () =>
      MOBILE_COMMUNITY_LINKS.filter((item) => features?.[item.feature] !== false),
    [features],
  );

  React.useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onMobileDrawerOpenChange?.(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileDrawerOpen, onMobileDrawerOpenChange]);

  const renderCategoryLinks = (onNavigate?: () => void) => (
    <>
      {quickNav.length > 0 ? (
        <div className="space-y-0.5">
          {quickNav.map((item) => {
            const active = activeKey === item.id;
            return (
              <Link
                key={item.id}
                href={item.href}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate}
                className={cn(
                  "of-press flex min-h-[40px] items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[14px] leading-5 min-[850px]:min-h-0",
                  active
                    ? "bg-[var(--surface)] font-semibold text-[var(--text)] border border-[var(--border)]"
                    : "text-[var(--text)] border border-transparent of-hover-surface",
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
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </div>
      ) : null}

      <p className="mt-5 mb-2 px-3 text-[12px] font-medium text-[var(--muted)]">
        浏览分类
      </p>
      <div className="space-y-0.5">
        {categories.map((cat) => {
          const active = activeKey === cat.slug;
          return (
            <Link
              key={cat.slug}
              href={cat.href}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate}
              className={cn(
                "of-press flex min-h-[40px] items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[14px] leading-5 min-[850px]:min-h-0",
                active
                  ? "bg-[var(--surface)] font-semibold text-[var(--text)] border border-[var(--border)]"
                  : "text-[var(--text)] border border-transparent of-hover-surface",
              )}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: cat.color }}
              />
              <span className="truncate">{cat.name}</span>
            </Link>
          );
        })}
      </div>
    </>
  );

  return (
    <div className={cn("of-container py-4 min-[850px]:py-6", className)}>
      {/* 850-1099px 中等视口：顶部分区横向导航条 */}
      <nav
        aria-label="分区快速切换"
        className="mb-4 hidden items-center gap-1.5 overflow-x-auto pb-1 min-[850px]:flex min-[1100px]:hidden"
      >
        {quickNav.map((item) => {
          const active = activeKey === item.id;
          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "of-press inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-[13px] whitespace-nowrap",
                active
                  ? "border-[var(--accent)] bg-[var(--surface)] font-semibold text-[var(--text)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] of-hover-surface",
              )}
            >
              {item.label}
            </Link>
          );
        })}
        {categories.map((cat) => {
          const active = activeKey === cat.slug;
          return (
            <Link
              key={cat.slug}
              href={cat.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "of-press inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-[13px] whitespace-nowrap",
                active
                  ? "border-[var(--accent)] bg-[var(--surface)] font-semibold text-[var(--text)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface",
              )}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: cat.color }}
              />
              <span>{cat.name}</span>
            </Link>
          );
        })}
      </nav>

      {/* 手机抽屉 */}
      {mobileDrawerOpen ? (
        <div
          className="fixed inset-0 z-50 flex min-[850px]:hidden"
          role="presentation"
        >
          <div
            className="of-dialog-backdrop fixed inset-0 bg-slate-950/45"
            aria-hidden="true"
            onClick={closeDrawer}
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="分区导航"
            className="of-drawer-left relative z-10 flex h-full w-[min(280px,82vw)] flex-col border-r border-[var(--border)] bg-[var(--bg)] p-4 shadow-lg overflow-y-auto"
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[15px] font-semibold text-[var(--text)]">
                分区导航
              </span>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="关闭分区导航"
                title="关闭"
                className="of-press inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer"
              >
                <X className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="移动端分区列表">
              <div className="mb-3 space-y-0.5 border-b border-[var(--border)] pb-3">
                <Link
                  href="/search"
                  onClick={closeDrawer}
                  className="of-press of-hover-surface flex min-h-[42px] items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-[14px] leading-5 text-[var(--text)]"
                >
                  <Search
                    className="h-4 w-4 shrink-0 text-[var(--muted)]"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>搜索主题与标签</span>
                </Link>
              </div>
              {renderCategoryLinks(closeDrawer)}

              {visibleMobileCommunityLinks.length > 0 ? (
                <>
                  <p className="mt-5 mb-2 px-3 text-[12px] font-medium text-[var(--muted)]">
                    成长与活动
                  </p>
                  <div className="space-y-0.5">
                    {visibleMobileCommunityLinks.map(({ href, label, Icon }) => (
                      <Link
                        key={href}
                        href={href}
                        onClick={closeDrawer}
                        className="of-press of-hover-surface flex min-h-[42px] items-center gap-2.5 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-[14px] leading-5 text-[var(--text)]"
                      >
                        <Icon
                          className="h-4 w-4 shrink-0 text-[var(--muted)]"
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                        <span className="truncate">{label}</span>
                      </Link>
                    ))}
                  </div>
                </>
              ) : null}

              <div className="mt-4 border-t border-[var(--border)] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    closeDrawer();
                    setModalOpen(true);
                  }}
                  className="of-press of-hover-surface flex min-h-[42px] w-full items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-left text-[14px] leading-5 text-[var(--text)] cursor-pointer"
                >
                  <SlidersHorizontal
                    className="h-4 w-4 shrink-0 text-[var(--muted)]"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>显示偏好</span>
                </button>
              </div>
            </nav>
          </aside>
        </div>
      ) : null}

      <div className="of-forum-grid">
        {/* >=1100px 桌面左侧栏 */}
        <nav
          aria-label="分区导航"
          className="hidden min-[1100px]:block sticky top-[88px]"
        >
          {renderCategoryLinks()}
        </nav>

        {/* 主内容列 */}
        <main id="main-content" className="min-w-0">
          {children}
        </main>

        {/* 右侧栏（窄屏自然排到底部） */}
        <aside className="min-w-0 space-y-4">
          {sidebar}
          <PluginSlot name="home.sidebar" registry={slotRegistry} />
        </aside>
      </div>
    </div>
  );
}
