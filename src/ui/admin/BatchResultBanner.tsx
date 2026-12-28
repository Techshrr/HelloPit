"use client";

import * as React from "react";
import { X } from "lucide-react";
import { Badge } from "@/ui/primitives";

export interface BatchResultItem {
  id: string;
  status: "ok" | "skipped" | "error" | string;
  reason?: string | null;
  code?: string | null;
}

export interface BatchResultBannerProps {
  items: ReadonlyArray<BatchResultItem>;
  onDismiss: () => void;
}

export function BatchResultBanner({ items, onDismiss }: BatchResultBannerProps) {
  if (items.length === 0) return null;

  const okCount = items.filter((i) => i.status === "ok" || i.status === "succeeded").length;
  const skipCount = items.filter((i) => i.status === "skipped").length;
  const errCount = items.length - okCount - skipCount;

  return (
    <div
      role="status"
      className="rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-[var(--text)]">
          <span>批量处理结果：</span>
          <Badge tone="good">成功 {okCount}</Badge>
          {skipCount > 0 ? <Badge tone="warn">跳过 {skipCount}</Badge> : null}
          {errCount > 0 ? <Badge tone="danger">失败 {errCount}</Badge> : null}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭批量结果"
          className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] text-[var(--muted)] of-hover-surface cursor-pointer"
        >
          <X className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <ul className="mt-2.5 mb-0 list-none space-y-1 p-0 text-[13px] text-[var(--muted)]">
        {items.slice(0, 25).map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2">
            <span className="of-num font-mono text-[var(--text)]">#{item.id}</span>
            <span>
              {item.status === "ok" || item.status === "succeeded"
                ? "已生效"
                : item.status === "skipped"
                  ? "已跳过"
                  : "失败"}
            </span>
            {item.reason || item.code ? (
              <span>— {item.reason ?? item.code}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
