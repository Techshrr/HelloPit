"use client";

import * as React from "react";
import Link from "next/link";
import { Bookmark } from "lucide-react";
import type { BookmarkListItem } from "@/modules/wallet";
import { apiRequest } from "@/ui/forum";
import { Badge, Button, buttonClasses, EmptyState, useToast } from "@/ui/primitives";

export function BookmarksClient({ initialItems }: { initialItems: BookmarkListItem[] }) {
  const { push } = useToast();
  const [items, setItems] = React.useState(initialItems);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const removeBookmark = async (item: BookmarkListItem) => {
    setBusyId(item.id);
    const res = await apiRequest<{ ok: boolean }>("/api/bookmarks", {
      method: "PUT",
      body: {
        targetType: item.targetType,
        targetId: item.targetId,
        enabled: false,
      },
    });
    setBusyId(null);
    if (!res.ok) {
      push({ tone: "danger", title: "取消收藏失败", description: res.message });
      return;
    }
    setItems((prev) => prev.filter((x) => x.id !== item.id));
    push({ tone: "success", title: "已取消收藏" });
  };

  if (items.length === 0) {
    return (
      <div className="of-panel">
        <EmptyState
          icon={<Bookmark className="h-5 w-5" strokeWidth={1.8} />}
          title="还没有收藏内容"
          description="收藏夹仅你本人可见，随时可在主题或回复下方点击收藏。"
          action={
            <Link href="/" className={buttonClasses({ variant: "primary" })}>
              浏览社区讨论
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="of-panel divide-y divide-[var(--border)] overflow-hidden">
      {items.map((item) => (
        <article
          key={item.id}
          className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 sm:px-5"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">{item.targetType === "topic" ? "主题" : "回复"}</Badge>
              {item.available ? (
                <Link
                  href={item.link}
                  className="text-[15px] font-medium text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                >
                  {item.title}
                  {item.floor ? ` #${item.floor}` : ""}
                </Link>
              ) : (
                <span className="text-[14px] text-[var(--muted)]">{item.title}</span>
              )}
            </div>
            {item.available && item.excerpt ? (
              <p className="m-0 line-clamp-2 text-[13px] leading-5 text-[var(--muted)]">
                {item.excerpt}
              </p>
            ) : null}
            <p className="m-0 text-[12px] text-[var(--muted)]">
              收藏于 {new Date(item.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
              {item.available && item.authorName ? ` · 作者 ${item.authorName}` : ""}
            </p>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={busyId === item.id}
            onClick={() => void removeBookmark(item)}
          >
            取消收藏
          </Button>
        </article>
      ))}
    </div>
  );
}
