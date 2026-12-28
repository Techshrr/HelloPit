"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export interface DualPaginationProps {
  page: number;
  totalPages: number;
  basePath: string;
  /** 需保留的排序与筛选查询参数 */
  query?: Record<string, string | number | undefined>;
  /** 渲染模式：顶部轻分页或底部页码+直达输入 */
  variant?: "top" | "bottom";
  className?: string;
}

export function buildPageHref(
  basePath: string,
  targetPage: number,
  query?: Record<string, string | number | undefined>,
): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === "" || k === "page") continue;
      params.set(k, String(v));
    }
  }
  if (targetPage > 1) {
    params.set("page", String(targetPage));
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function getPageItems(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const result: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) result.push("ellipsis");
  for (let p = start; p <= end; p++) result.push(p);
  if (end < total - 1) result.push("ellipsis");
  result.push(total);
  return result;
}

/**
 * 双分页组件：
 * - top：轻分页（当前页 / 总页数 + 上/下一页）
 * - bottom：页码按钮 + 直达页码输入表单，支持无 JS 回退提交
 */
export function DualPagination({
  page,
  totalPages,
  basePath,
  query,
  variant = "bottom",
  className,
}: DualPaginationProps) {
  const safeTotal = Math.max(1, Math.trunc(totalPages));
  const safePage = Math.min(safeTotal, Math.max(1, Math.trunc(page)));
  const jumpId = React.useId();

  // 单页内容隐藏无效翻页控件与 1 / 1 占位
  if (safeTotal <= 1) {
    return null;
  }

  if (variant === "top") {
    return (
      <nav
        aria-label="顶部分页"
        className={cn("of-num inline-flex items-center gap-1.5 text-[13px] text-[var(--muted)]", className)}
      >
        <span>
          {safePage} / {safeTotal}
        </span>
        {safePage > 1 ? (
          <Link
            href={buildPageHref(basePath, safePage - 1, query)}
            aria-label="上一页"
            title="上一页"
            className="of-press of-hover-surface inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text)]"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] opacity-40"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </span>
        )}
        {safePage < safeTotal ? (
          <Link
            href={buildPageHref(basePath, safePage + 1, query)}
            aria-label="下一页"
            title="下一页"
            className="of-press of-hover-surface inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text)]"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] opacity-40"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </span>
        )}
      </nav>
    );
  }

  const items = getPageItems(safePage, safeTotal);

  return (
    <nav
      aria-label="底部分页"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px]",
        className,
      )}
    >
      <div className="of-num flex flex-wrap items-center gap-1">
        {safePage > 1 ? (
          <Link
            href={buildPageHref(basePath, safePage - 1, query)}
            className="of-press of-hover-surface inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--text)]"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>上一页</span>
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-[var(--border)] px-2.5 text-[var(--muted)] opacity-50"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>上一页</span>
          </span>
        )}

        {items.map((item, idx) =>
          item === "ellipsis" ? (
            <span
              key={`e-${idx}`}
              className="px-1.5 text-[var(--muted)]"
              aria-hidden="true"
            >
              …
            </span>
          ) : item === safePage ? (
            <span
              key={item}
              aria-current="page"
              className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-[6px] bg-[var(--accent)] px-2 font-medium text-[var(--on)]"
            >
              {item}
            </span>
          ) : (
            <Link
              key={item}
              href={buildPageHref(basePath, item, query)}
              aria-label={`第 ${item} 页`}
              className="of-press of-hover-surface inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-[6px] px-2 text-[var(--text)]"
            >
              {item}
            </Link>
          ),
        )}

        {safePage < safeTotal ? (
          <Link
            href={buildPageHref(basePath, safePage + 1, query)}
            className="of-press of-hover-surface inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--text)]"
          >
            <span>下一页</span>
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-[var(--border)] px-2.5 text-[var(--muted)] opacity-50"
          >
            <span>下一页</span>
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </span>
        )}
      </div>

      {safeTotal > 1 ? (
        <form
          method="get"
          action={basePath}
          className="flex items-center gap-2 text-[var(--muted)]"
        >
          {query
            ? Object.entries(query).map(([k, v]) =>
                v === undefined || v === "" || k === "page" ? null : (
                  <input key={k} type="hidden" name={k} value={String(v)} />
                ),
              )
            : null}
          <label htmlFor={jumpId} className="whitespace-nowrap">
            跳至
          </label>
          <input
            id={jumpId}
            name="page"
            type="number"
            min={1}
            max={safeTotal}
            defaultValue={safePage}
            inputMode="numeric"
            aria-label="输入目标页码"
            className="of-num h-[34px] w-16 rounded-[6px] border border-[var(--control)] bg-[var(--surface)] px-2 text-center text-[var(--text)]"
          />
          <button
            type="submit"
            className="of-press of-hover-surface inline-flex h-[34px] items-center rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--text)] cursor-pointer"
          >
            跳转
          </button>
        </form>
      ) : null}
    </nav>
  );
}
