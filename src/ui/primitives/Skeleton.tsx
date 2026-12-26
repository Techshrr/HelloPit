import * as React from "react";
import { cn } from "@/ui/utils/cn";

export function Skeleton({
  className,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn("of-skeleton", className)}
      {...rest}
    />
  );
}

/**
 * 与真实主题列表行等高的骨架（桌面最小 74px），避免 CLS 布局抖动。
 */
export function TopicListSkeleton({ rows = 5 }: { rows?: number }) {
  const count = Math.max(1, Math.min(20, rows));
  return (
    <div role="status" aria-label="正在加载主题列表" className="divide-y divide-[var(--border)]">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="flex min-h-[74px] items-center gap-3.5 px-5 py-3.5"
        >
          <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4 max-w-[420px]" />
            <Skeleton className="h-3 w-48 max-w-full" />
          </div>
          <Skeleton className="h-6 w-10 shrink-0 rounded-[6px]" />
        </div>
      ))}
    </div>
  );
}
