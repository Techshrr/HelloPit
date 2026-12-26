"use client";

import * as React from "react";
import Link from "next/link";
import {
  Award,
  Bookmark,
  CalendarCheck,
  ChartNoAxesColumn,
  Clock3,
  ListChecks,
  Megaphone,
  MessageSquareText,
  MessagesSquare,
  PenLine,
  Ticket,
} from "lucide-react";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";
import { ForumHomeFrame } from "./AppFrame";
import type { ForumCategoryItem, ForumQuickNavItem } from "./ForumShell";
import type { HeaderUser } from "./SiteHeader";
import type { PluginSlotRegistry } from "./PluginSlot";

export interface HomeSortOption {
  key: "active" | "latest" | "hot" | "featured";
  label: string;
}

export const HOME_SORT_OPTIONS: ReadonlyArray<HomeSortOption> = [
  { key: "active", label: "最近活跃" },
  { key: "latest", label: "最新" },
  { key: "hot", label: "热门" },
  { key: "featured", label: "精华" },
];

export const DEFAULT_FORUM_CATEGORIES: ReadonlyArray<ForumCategoryItem> = [
  { slug: "general", name: "综合讨论", color: "#6088ac", href: "/c/general" },
  { slug: "share", name: "经验分享", color: "#23917a", href: "/c/share" },
  { slug: "qa", name: "问答求助", color: "#c27c36", href: "/c/qa" },
  { slug: "resources", name: "资源推荐", color: "#8168af", href: "/c/resources" },
  { slug: "meta", name: "站务反馈", color: "#8c969f", href: "/c/meta" },
];

export interface HomePageTopicSummary {
  id: string;
  title: string;
  categoryName: string;
  categorySlug: string;
  categoryColor: string;
  authorName: string;
  authorUsername: string;
  lastActivityLabel: string;
  replyCount: number;
}

export interface HomePageShellProps {
  brand: {
    name: string;
    shortName: string;
    description: string;
    logoUrl: string | null;
    darkLogoUrl: string | null;
    iconUrl: string | null;
    brandVersion: number;
    icp: string | null;
    policeRecord: string | null;
  };
  user?: HeaderUser | null;
  categories?: ReadonlyArray<ForumCategoryItem>;
  activeKey?: string;
  sort?: HomeSortOption["key"];
  page?: number;
  totalPages?: number;
  topics?: ReadonlyArray<HomePageTopicSummary>;
  announcement?: string | null;
  slotRegistry?: PluginSlotRegistry;
}

/**
 * 真实论坛三栏首页壳（无假帖、无模拟统计，供 M4 直接接入真实查询）。
 */
export function HomePageShell({
  brand,
  user = null,
  categories = DEFAULT_FORUM_CATEGORIES,
  activeKey = "all",
  sort = "active",
  page = 1,
  totalPages = 1,
  topics = [],
  announcement = null,
  slotRegistry,
}: HomePageShellProps) {
  const quickNav = React.useMemo<ForumQuickNavItem[]>(
    () => [
      {
        id: "all",
        label: "全部讨论",
        href: "/",
        icon: <MessagesSquare className="h-[18px] w-[18px]" strokeWidth={1.8} />,
      },
      {
        id: "latest",
        label: "最新发布",
        href: "/?sort=latest",
        icon: <Clock3 className="h-[18px] w-[18px]" strokeWidth={1.8} />,
      },
      {
        id: "bookmarks",
        label: "我的收藏",
        href: "/bookmarks",
        icon: <Bookmark className="h-[18px] w-[18px]" strokeWidth={1.8} />,
      },
    ],
    [],
  );

  const sidebar = (
    <>
      <Link
        href="/new"
        className={buttonClasses({
          variant: "primary",
          size: "lg",
          fullWidth: true,
          className: "hidden min-[850px]:inline-flex",
        })}
      >
        <PenLine className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
        <span>发布主题</span>
      </Link>

      {announcement ? (
        <section aria-label="社区公告" className="of-panel p-5">
          <h2 className="mt-0 mb-2.5 flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <Megaphone className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
            <span>社区公告</span>
          </h2>
          <p className="m-0 text-[14px] leading-6 text-[var(--text)] [overflow-wrap:anywhere]">
            {announcement}
          </p>
        </section>
      ) : (
        <section aria-label="社区指南" className="of-panel p-5">
          <h2 className="mt-0 mb-2 flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
            <MessageSquareText
              className="h-4 w-4 text-[var(--muted)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>社区简介</span>
          </h2>
          <p className="m-0 text-[14px] leading-6 text-[var(--muted)] [overflow-wrap:anywhere]">
            {brand.description}
          </p>
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <Link
              href="/about"
              className="text-[13px] font-medium text-[var(--link)] hover:underline"
            >
              阅读社区说明 →
            </Link>
          </div>
        </section>
      )}

      <section aria-label="成长与活动入口" className="of-panel p-4">
        <h2 className="mt-0 mb-2 px-1 text-[14px] font-semibold text-[var(--text)]">
          社区与活动
        </h2>
        <nav aria-label="成长与活动导航" className="space-y-0.5">
          {[
            { href: "/growth", label: "我的成长", Icon: Award },
            { href: "/check-in", label: "每日签到", Icon: CalendarCheck },
            { href: "/tasks", label: "任务中心", Icon: ListChecks },
            { href: "/rankings", label: "社区榜单", Icon: ChartNoAxesColumn },
            { href: "/giveaways", label: "活动抽奖", Icon: Ticket },
          ].map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              className="of-press of-hover-surface flex items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-2 text-[14px] text-[var(--text)]"
            >
              <Icon className="h-4 w-4 shrink-0 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </section>
    </>
  );

  return (
    <ForumHomeFrame
      brand={brand}
      user={user}
      quickNav={quickNav}
      categories={categories}
      activeKey={activeKey}
      sidebar={sidebar}
      slotRegistry={slotRegistry}
    >
      <div className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 sm:px-5">
          <nav aria-label="主题排序" className="flex items-center gap-4 sm:gap-6">
            {HOME_SORT_OPTIONS.map((opt) => {
              const isCurrent = sort === opt.key;
              const href = opt.key === "active" ? "/" : `/?sort=${opt.key}`;
              return (
                <Link
                  key={opt.key}
                  href={href}
                  aria-current={isCurrent ? "page" : undefined}
                  className={cn(
                    "border-b-2 py-3.5 text-[14px] whitespace-nowrap",
                    isCurrent
                      ? "border-[var(--accent)] font-semibold text-[var(--text)]"
                      : "border-transparent text-[var(--muted)] of-hover-link",
                  )}
                >
                  {opt.label}
                </Link>
              );
            })}
          </nav>

          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/"
            query={sort === "active" ? undefined : { sort }}
            variant="top"
          />
        </div>

        {topics.length === 0 ? (
          <EmptyState
            title="这里还没有主题"
            description="新站点不预置任何模拟帖子。你可以发布第一篇讨论，或从左侧切换其他分区。"
            action={
              <>
                <Link
                  href="/new"
                  className={buttonClasses({ variant: "primary", size: "md" })}
                >
                  <PenLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                  <span>发布第一篇主题</span>
                </Link>
                <Link
                  href="/about"
                  className={buttonClasses({ variant: "secondary", size: "md" })}
                >
                  了解社区
                </Link>
              </>
            }
          />
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {topics.map((topic) => (
              <article
                key={topic.id}
                className="of-hover-row flex min-h-[74px] items-center gap-3.5 px-4 py-3.5 sm:px-5"
              >
                <Link
                  href={`/u/${encodeURIComponent(topic.authorUsername)}`}
                  aria-label={`${topic.authorName} 的主页`}
                  className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--soft)] text-[14px] font-semibold text-[var(--text)] sm:inline-flex"
                >
                  {topic.authorName.slice(0, 1) || "?"}
                </Link>
                <div className="min-w-0 flex-1">
                  <h2 className="m-0 text-[16px] font-medium leading-6 text-[var(--text)]">
                    <Link
                      href={`/t/${encodeURIComponent(topic.id)}`}
                      className="line-clamp-2 of-hover-link"
                    >
                      {topic.title}
                    </Link>
                  </h2>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-5 text-[var(--muted)]">
                    <Link
                      href={`/c/${encodeURIComponent(topic.categorySlug)}`}
                      className="inline-flex items-center gap-1.5 of-hover-link"
                    >
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: topic.categoryColor }}
                      />
                      <span>{topic.categoryName}</span>
                    </Link>
                    <span aria-hidden="true">·</span>
                    <Link
                      href={`/u/${encodeURIComponent(topic.authorUsername)}`}
                      className="of-hover-link"
                    >
                      {topic.authorName}
                    </Link>
                    <span aria-hidden="true">·</span>
                    <span>{topic.lastActivityLabel}</span>
                  </div>
                </div>
                <Link
                  href={`/t/${encodeURIComponent(topic.id)}#replies`}
                  aria-label={`${topic.replyCount} 条回复`}
                  className="of-num shrink-0 rounded-[6px] bg-[var(--soft)] px-2.5 py-0.5 text-[13px] text-[var(--muted)] of-hover-link"
                >
                  {topic.replyCount}
                </Link>
              </article>
            ))}
          </div>
        )}

        {totalPages > 1 ? (
          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/"
            query={sort === "active" ? undefined : { sort }}
            variant="bottom"
          />
        ) : null}
      </div>
    </ForumHomeFrame>
  );
}
