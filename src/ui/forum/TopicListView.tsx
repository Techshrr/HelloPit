"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  MessageSquare,
  PenLine,
  Pin,
  Sparkles,
} from "lucide-react";
import type { TopicRowItem, TopicSort } from "@/modules/community-read";
import { Badge, buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { buildPageHref } from "@/ui/primitives/DualPagination";
import { cn } from "@/ui/utils/cn";

export const BOARD_SORT_OPTIONS: ReadonlyArray<{ key: TopicSort; label: string }> = [
  { key: "active", label: "最近活跃" },
  { key: "latest", label: "最新" },
  { key: "hot", label: "热门" },
  { key: "featured", label: "精华" },
];

export type TopicListRow = TopicRowItem & {
  authorAvatarUrl?: string | null;
  lastReplyAuthorName?: string | null;
  hasUnread?: boolean;
  lastReadFloor?: number | null;
};

export interface TopicListViewProps {
  basePath: string;
  sort: TopicSort;
  page: number;
  totalPages: number;
  topics: ReadonlyArray<TopicListRow>;
  emptyTitle?: string;
  emptyDescription?: string;
  showCategory?: boolean;
  /** 空态主按钮目标地址（默认 /new） */
  composeHref?: string;
  /** 是否显示「了解社区」链接（仅当 /about 已发布时传 true，默认 false） */
  showAboutLink?: boolean;
  /** 需透传到排序与分页链接中的额外查询参数（如 { filter: "unanswered" }） */
  extraQuery?: Record<string, string | undefined>;
  headerSlot?: React.ReactNode;
}

function getFirstGrapheme(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "?";
  try {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const next = segmenter.segment(trimmed)[Symbol.iterator]().next();
    return next.done ? "?" : next.value.segment;
  } catch {
    return Array.from(trimmed)[0] ?? "?";
  }
}

function isSafeAvatarUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    (trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  );
}

function TopicAuthorAvatar({
  username,
  name,
  avatarUrl,
}: {
  username: string;
  name: string;
  avatarUrl?: string | null;
}) {
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null);
  const safeUrl = isSafeAvatarUrl(avatarUrl) ? avatarUrl.trim() : null;
  const showImg = Boolean(safeUrl && failedUrl !== safeUrl);

  return (
    <Link
      href={`/u/${encodeURIComponent(username)}`}
      aria-label={`${name} 的主页`}
      className="hidden h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--border-strong)] bg-[var(--soft)] text-[14px] font-semibold text-[var(--text)] select-none sm:inline-flex"
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={safeUrl!}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          onError={() => setFailedUrl(safeUrl)}
          className="h-full w-full object-cover"
        />
      ) : (
        getFirstGrapheme(name)
      )}
    </Link>
  );
}

/**
 * 高密度主题列表（SSR 完整 HTML，无 JS 仍可浏览与翻页）：
 * - 1440×900 可见 ≥7 条，390×844 可见 ≥5 条
 * - 标题字重 500（font-medium），头像优先真实图片失败回退字素（支持中文与 emoji）
 * - 回复数采用轻量等宽数字 + MessageSquare 图标，两页以内隐藏跳页输入框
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
  composeHref = "/new",
  showAboutLink = false,
  extraQuery,
  headerSlot,
}: TopicListViewProps) {
  const mergedQuery: Record<string, string> = {};
  if (extraQuery) {
    for (const [k, v] of Object.entries(extraQuery)) {
      if (v) mergedQuery[k] = v;
    }
  }
  if (sort !== "active") {
    mergedQuery.sort = sort;
  }
  const sortQuery = Object.keys(mergedQuery).length > 0 ? mergedQuery : undefined;
  const safeTotal = Math.max(1, Math.trunc(totalPages));
  const safePage = Math.min(safeTotal, Math.max(1, Math.trunc(page)));

  return (
    <div className="of-panel overflow-hidden">
      {headerSlot}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3.5 sm:px-5">
        <nav aria-label="主题排序" className="flex min-w-0 items-center gap-3.5 overflow-x-auto overflow-y-hidden sm:gap-6">
          {BOARD_SORT_OPTIONS.map((opt) => {
            const isCurrent = sort === opt.key;
            const sp = new URLSearchParams();
            if (extraQuery) {
              for (const [k, v] of Object.entries(extraQuery)) {
                if (v) sp.set(k, v);
              }
            }
            if (opt.key !== "active") sp.set("sort", opt.key);
            const qs = sp.toString();
            const href = qs ? `${basePath}?${qs}` : basePath;
            return (
              <Link
                key={opt.key}
                href={href}
                aria-current={isCurrent ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-[40px] items-center border-b-2 py-2 text-[14px] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--focus)] focus-visible:outline-offset-[-2px] sm:min-h-0 sm:py-2.5",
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
          page={safePage}
          totalPages={safeTotal}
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
            <div className="flex flex-col items-center gap-2.5">
              <Link
                href={composeHref}
                className={buttonClasses({
                  variant: "primary",
                  size: "md",
                  className: "min-h-[40px] sm:min-h-0",
                })}
              >
                <PenLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>发布第一篇主题</span>
              </Link>
              {showAboutLink ? (
                <Link
                  href="/about"
                  className="text-[13px] font-medium text-[var(--link)] no-underline hover:underline"
                >
                  了解社区
                </Link>
              ) : null}
            </div>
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

            const hasResumeAnchor =
              typeof topic.lastReadFloor === "number" &&
              topic.lastReadFloor > 0 &&
              typeof topic.lastVisibleFloor === "number" &&
              topic.lastVisibleFloor > topic.lastReadFloor;
            const resumePage = hasResumeAnchor
              ? Math.floor((topic.lastReadFloor! - 1) / 30) + 1
              : 1;
            const resumeHref = hasResumeAnchor
              ? `/t/${encodeURIComponent(topic.id)}${resumePage > 1 ? `?page=${resumePage}` : ""}#floor-${topic.lastReadFloor}`
              : null;

            return (
              <article
                key={topic.id}
                className="of-hover-row flex min-h-[60px] items-center gap-3 px-3.5 py-2.5 sm:min-h-[64px] sm:gap-3.5 sm:px-5"
              >
                <TopicAuthorAvatar
                  username={topic.authorUsername}
                  name={topic.authorName}
                  avatarUrl={topic.authorAvatarUrl}
                />

                <div className="min-w-0 flex-1">
                  <h2 className="m-0 text-[15px] font-medium leading-[1.45] text-[var(--text)] sm:text-[16px]">
                    <Link
                      href={`/t/${encodeURIComponent(topic.id)}`}
                      title={topic.title}
                      className="inline-flex max-w-full items-baseline gap-1.5 of-hover-link [overflow-wrap:anywhere]"
                    >
                      {topic.hasUnread ? (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 -translate-y-0.5 rounded-full bg-[var(--accent)]"
                        />
                      ) : null}
                      <span className="line-clamp-2">
                        {topic.title}
                        {topic.hasUnread ? <span className="sr-only">（有新回复）</span> : null}
                      </span>
                    </Link>
                  </h2>

                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] leading-5 text-[var(--muted)] sm:text-[13px]">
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
                      {topic.lastReplyAuthorName ? (
                        <span className="mr-1 hidden sm:inline">
                          末回：{topic.lastReplyAuthorName}
                        </span>
                      ) : null}
                      <time dateTime={topic.lastActivityIso}>{topic.lastActivityLabel}</time>
                    </Link>

                    {resumeHref ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <Link
                          href={resumeHref}
                          className="font-medium text-[var(--link)] of-hover-link"
                        >
                          继续 #{topic.lastReadFloor}
                        </Link>
                      </>
                    ) : null}
                  </div>
                </div>

                <Link
                  href={lastReplyHref}
                  aria-label={`${topic.replyCount} 条回复${topic.lastVisibleFloor ? `，最新 #${topic.lastVisibleFloor}` : ""}`}
                  className={cn(
                    "of-num inline-flex min-w-[44px] shrink-0 items-center justify-end gap-1 rounded-[6px] px-1.5 py-1 text-[13px] of-hover-link",
                    topic.replyCount > 0
                      ? "font-medium text-[var(--text)]"
                      : "font-normal text-[var(--muted)]",
                  )}
                >
                  <MessageSquare
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      topic.replyCount > 0 ? "text-[var(--muted)]" : "opacity-75",
                    )}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>{topic.replyCount}</span>
                </Link>
              </article>
            );
          })}
        </div>
      )}

      {safeTotal > 2 ? (
        <DualPagination
          page={safePage}
          totalPages={safeTotal}
          basePath={basePath}
          query={sortQuery}
          variant="bottom"
        />
      ) : safeTotal === 2 ? (
        <nav
          aria-label="底部分页"
          className="of-num flex flex-wrap items-center justify-center gap-1.5 border-t border-[var(--border)] px-4 py-3 text-[13px]"
        >
          {safePage > 1 ? (
            <Link
              href={buildPageHref(basePath, safePage - 1, sortQuery)}
              className="of-press of-hover-surface inline-flex min-h-[40px] items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--text)] sm:min-h-[34px]"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>上一页</span>
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className="inline-flex min-h-[40px] items-center gap-1 rounded-[6px] border border-[var(--border)] px-2.5 text-[var(--muted)] opacity-50 sm:min-h-[34px]"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>上一页</span>
            </span>
          )}

          {[1, 2].map((num) =>
            num === safePage ? (
              <span
                key={num}
                aria-current="page"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[6px] bg-[var(--accent)] px-2 font-medium text-[var(--on)] sm:min-h-[34px] sm:min-w-[34px]"
              >
                {num}
              </span>
            ) : (
              <Link
                key={num}
                href={buildPageHref(basePath, num, sortQuery)}
                aria-label={`第 ${num} 页`}
                className="of-press of-hover-surface inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[6px] px-2 text-[var(--text)] sm:min-h-[34px] sm:min-w-[34px]"
              >
                {num}
              </Link>
            ),
          )}

          {safePage < safeTotal ? (
            <Link
              href={buildPageHref(basePath, safePage + 1, sortQuery)}
              className="of-press of-hover-surface inline-flex min-h-[40px] items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--text)] sm:min-h-[34px]"
            >
              <span>下一页</span>
              <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            </Link>
          ) : (
            <span
              aria-disabled="true"
              className="inline-flex min-h-[40px] items-center gap-1 rounded-[6px] border border-[var(--border)] px-2.5 text-[var(--muted)] opacity-50 sm:min-h-[34px]"
            >
              <span>下一页</span>
              <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            </span>
          )}
        </nav>
      ) : null}
    </div>
  );
}
