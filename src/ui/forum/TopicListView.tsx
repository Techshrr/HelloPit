import * as React from "react";
import Link from "next/link";
import { CheckCircle2, Lock, PenLine, Pin, Sparkles } from "lucide-react";
import type { TopicRowItem, TopicSort } from "@/modules/community-read";
import { Badge, buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export const BOARD_SORT_OPTIONS: ReadonlyArray<{ key: TopicSort; label: string }> = [
  { key: "active", label: "最近活跃" },
  { key: "latest", label: "最新" },
  { key: "hot", label: "热门" },
  { key: "featured", label: "精华" },
];

export interface TopicListViewProps {
  basePath: string;
  sort: TopicSort;
  page: number;
  totalPages: number;
  topics: ReadonlyArray<TopicRowItem>;
  emptyTitle?: string;
  emptyDescription?: string;
  showCategory?: boolean;
  headerSlot?: React.ReactNode;
}

/**
 * 纯服务端渲染高密度主题列表（无 JS 可完整扫描阅读与翻页）：
 * - 行最小高度 74px、头像 36px、标题最多两行、等宽数字、分类细色点
 * - 头像、标题、分类、作者、末回各自独立链接，零嵌套链接
 */
export function TopicListView({
  basePath,
  sort,
  page,
  totalPages,
  topics,
  emptyTitle = "还没有公开讨论",
  emptyDescription = "这里还没有公开讨论，发布第一篇主题开启交流。",
  showCategory = true,
  headerSlot,
}: TopicListViewProps) {
  const sortQuery = sort === "active" ? undefined : { sort };

  return (
    <div className="of-panel overflow-hidden">
      {headerSlot}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3.5 sm:px-5">
        <nav aria-label="主题排序" className="flex min-w-0 items-center gap-3.5 overflow-x-auto sm:gap-6">
          {BOARD_SORT_OPTIONS.map((opt) => {
            const isCurrent = sort === opt.key;
            const href = opt.key === "active" ? basePath : `${basePath}?sort=${opt.key}`;
            return (
              <Link
                key={opt.key}
                href={href}
                aria-current={isCurrent ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex min-h-[42px] items-center border-b-2 py-2.5 text-[14px] whitespace-nowrap sm:min-h-0 sm:py-3",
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
          basePath={basePath}
          query={sortQuery}
          variant="top"
        />
      </div>

      {topics.length === 0 ? (
        <EmptyState
          title={emptyTitle}
          description={emptyDescription}
          action={
            <>
              <Link
                href="/new"
                className={buttonClasses({
                  variant: "primary",
                  size: "md",
                  className: "min-h-[40px] sm:min-h-0",
                })}
              >
                <PenLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>发布第一篇主题</span>
              </Link>
              <Link
                href="/about"
                className={buttonClasses({
                  variant: "secondary",
                  size: "md",
                  className: "min-h-[40px] sm:min-h-0",
                })}
              >
                了解社区
              </Link>
            </>
          }
        />
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {topics.map((topic) => {
            const lastFloorPage =
              topic.lastVisibleFloor && topic.lastVisibleFloor > 0
                ? Math.floor((topic.lastVisibleFloor - 1) / 30) + 1
                : 1;
            const lastReplyHref = topic.lastVisibleFloor
              ? `/t/${encodeURIComponent(topic.id)}${lastFloorPage > 1 ? `?page=${lastFloorPage}` : ""}#floor-${topic.lastVisibleFloor}`
              : `/t/${encodeURIComponent(topic.id)}#replies`;

            return (
              <article
                key={topic.id}
                className="of-hover-row flex min-h-[74px] items-center gap-3 px-3.5 py-3 sm:gap-3.5 sm:px-5"
              >
                <Link
                  href={`/u/${encodeURIComponent(topic.authorUsername)}`}
                  aria-label={`${topic.authorName} 的主页`}
                  className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--soft)] text-[14px] font-semibold text-[var(--text)] select-none sm:inline-flex"
                >
                  {topic.authorName.slice(0, 1) || "?"}
                </Link>

                <div className="min-w-0 flex-1">
                  <h2 className="m-0 text-[15px] sm:text-[16px] font-[550] leading-6 text-[var(--text)]">
                    <Link
                      href={`/t/${encodeURIComponent(topic.id)}`}
                      title={topic.title}
                      className="line-clamp-2 of-hover-link [overflow-wrap:anywhere]"
                    >
                      {topic.title}
                    </Link>
                  </h2>

                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-5 text-[var(--muted)]">
                    {topic.pinned ? (
                      <Badge tone="neutral" className="px-1.5 py-0 text-[12px]">
                        <Pin className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>{topic.pinScope === "global" ? "全站置顶" : "置顶"}</span>
                      </Badge>
                    ) : null}
                    {topic.featured ? (
                      <Badge tone="warn" className="px-1.5 py-0 text-[12px]">
                        <Sparkles className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>精华</span>
                      </Badge>
                    ) : null}
                    {topic.solved ? (
                      <Badge tone="good" className="px-1.5 py-0 text-[12px]">
                        <CheckCircle2 className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>已解决</span>
                      </Badge>
                    ) : null}
                    {topic.locked ? (
                      <Badge tone="neutral" className="px-1.5 py-0 text-[12px]">
                        <Lock className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                        <span>已锁定</span>
                      </Badge>
                    ) : null}

                    {showCategory ? (
                      <>
                        <Link
                          href={`/c/${encodeURIComponent(topic.categorySlug)}`}
                          className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]/80 of-hover-link"
                        >
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: topic.categoryColor }}
                          />
                          <span>{topic.categoryName}</span>
                        </Link>
                        <span aria-hidden="true">·</span>
                      </>
                    ) : null}

                    <Link
                      href={`/u/${encodeURIComponent(topic.authorUsername)}`}
                      className="of-hover-link"
                    >
                      {topic.authorName}
                    </Link>

                    {topic.tags.length > 0 ? (
                      <span className="hidden items-center gap-1.5 sm:inline-flex">
                        <span aria-hidden="true">·</span>
                        {topic.tags.map((tg) => (
                          <Link
                            key={tg.slug}
                            href={`/tag/${encodeURIComponent(tg.slug)}`}
                            className="rounded-[4px] bg-[var(--soft)] px-1.5 py-0 text-[12px] text-[var(--muted)] of-hover-link"
                          >
                            #{tg.name}
                          </Link>
                        ))}
                      </span>
                    ) : null}

                    <span aria-hidden="true">·</span>
                    <Link
                      href={lastReplyHref}
                      title={topic.lastActivityAbs}
                      className="of-hover-link"
                    >
                      <time dateTime={topic.lastActivityIso}>{topic.lastActivityLabel}</time>
                    </Link>
                  </div>
                </div>

                <Link
                  href={lastReplyHref}
                  aria-label={`${topic.replyCount} 条回复${topic.lastVisibleFloor ? `，最新 #${topic.lastVisibleFloor}` : ""}`}
                  className={cn(
                    "of-num inline-flex min-w-[38px] shrink-0 items-center justify-center rounded-[6px] px-2 py-1 text-[13px] font-medium of-hover-link",
                    topic.replyCount > 0
                      ? "bg-[var(--soft)] text-[var(--text)]"
                      : "border border-[var(--border)] bg-transparent text-[var(--muted)]",
                  )}
                >
                  {topic.replyCount}
                </Link>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <DualPagination
          page={page}
          totalPages={totalPages}
          basePath={basePath}
          query={sortQuery}
          variant="bottom"
        />
      ) : null}
    </div>
  );
}
