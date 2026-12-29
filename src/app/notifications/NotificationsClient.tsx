"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck, RefreshCw } from "lucide-react";
import type { NotificationKind, NotificationViewItem } from "@/modules/notifications";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum";
import { Badge, Button, EmptyState, ErrorState, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

function kindText(kind: NotificationKind): string {
  switch (kind) {
    case "mention":
      return "提及";
    case "reply":
      return "回复";
    case "subscribed":
      return "订阅";
    case "accepted":
      return "采纳";
    case "featured":
      return "精华";
    case "award":
      return "打赏";
    case "moderation":
      return "治理";
    case "system":
      return "系统";
    case "giveaway":
      return "活动";
    case "growth":
      return "成长";
  }
}

export function NotificationsClient({
  initialItems,
  initialUnreadCount,
  initialLatestId,
  unreadOnly,
}: {
  initialItems: NotificationViewItem[];
  initialUnreadCount: number;
  initialLatestId: string | null;
  unreadOnly: boolean;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [items, setItems] = React.useState(initialItems);
  const [unreadCount, setUnreadCount] = React.useState(initialUnreadCount);
  const [latestId, setLatestId] = React.useState<string | null>(initialLatestId);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [markingAll, setMarkingAll] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const refreshList = async () => {
    setErrorMsg(null);
    const res = await apiRequest<{
      items: NotificationViewItem[];
      unreadCount: number;
      latestId: string | null;
    }>(`/api/notifications${unreadOnly ? "?unread=1" : ""}`, { method: "GET" });
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setItems(res.data.items);
    setUnreadCount(res.data.unreadCount);
    setLatestId(res.data.latestId);
  };

  const markSingleRead = async (item: NotificationViewItem) => {
    if (item.readAt) return;
    setBusyId(item.id);
    const res = await apiRequest<{ ok: boolean }>("/api/notifications/read", {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("nread"),
      body: { ids: [item.id] },
    });
    setBusyId(null);
    if (!res.ok) {
      push({ tone: "danger", title: "标读失败", description: res.message });
      return;
    }
    const nowIso = new Date().toISOString();
    setItems((prev) =>
      unreadOnly
        ? prev.filter((x) => x.id !== item.id)
        : prev.map((x) => (x.id === item.id ? { ...x, readAt: nowIso } : x)),
    );
    setUnreadCount((c) => Math.max(0, c - 1));
  };

  const markAllRead = async () => {
    if (!latestId || unreadCount === 0) return;
    setMarkingAll(true);
    const res = await apiRequest<{ ok: boolean }>("/api/notifications/read", {
      method: "POST",
      idempotencyKey: makeIdempotencyKey("nreadall"),
      body: { throughId: latestId },
    });
    setMarkingAll(false);
    if (!res.ok) {
      push({ tone: "danger", title: "全部已读失败", description: res.message });
      return;
    }
    push({ tone: "success", title: "已将截止当前的消息标为已读" });
    await refreshList();
    router.refresh();
  };

  return (
    <div className="of-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3 sm:px-5">
        <div className="flex items-center gap-1.5">
          <Link
            href="/notifications"
            aria-current={!unreadOnly ? "page" : undefined}
            className={cn(
              "rounded-[6px] px-3 py-1.5 text-[13px]",
              !unreadOnly
                ? "bg-[var(--soft)] font-semibold text-[var(--text)]"
                : "text-[var(--muted)] of-hover-surface",
            )}
          >
            全部消息
          </Link>
          <Link
            href="/notifications?unread=1"
            aria-current={unreadOnly ? "page" : undefined}
            className={cn(
              "of-num rounded-[6px] px-3 py-1.5 text-[13px]",
              unreadOnly
                ? "bg-[var(--soft)] font-semibold text-[var(--text)]"
                : "text-[var(--muted)] of-hover-surface",
            )}
          >
            仅未读（{unreadCount}）
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void refreshList()}
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={markingAll}
            disabled={!latestId || unreadCount === 0}
            onClick={() => void markAllRead()}
          >
            <CheckCheck className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>全部已读</span>
          </Button>
        </div>
      </div>

      {errorMsg ? (
        <ErrorState
          title="加载通知失败"
          reason={errorMsg}
          action={
            <Button variant="primary" size="sm" onClick={() => void refreshList()}>
              重试
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" strokeWidth={1.8} />}
          title={unreadOnly ? "没有未读通知" : "暂时没有收到通知"}
          description="当有人提及、回复你，或你订阅的主题有新进展时，会出现在这里。"
        />
      ) : (
        <div className="divide-y divide-[var(--border)]">
          {items.map((item) => (
            <article
              key={item.id}
              className={cn(
                "flex flex-wrap items-start justify-between gap-3 px-4 py-4 sm:px-5",
                !item.readAt && "bg-[var(--op-bg)]/30",
              )}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  {!item.readAt ? (
                    <span
                      aria-label="未读"
                      className="h-2 w-2 rounded-full bg-[var(--link)]"
                    />
                  ) : null}
                  <Badge tone={item.kind === "mention" ? "link" : "neutral"}>
                    {kindText(item.kind)}
                  </Badge>
                  {item.actorName ? (
                    <span className="text-[13px] font-medium text-[var(--text)]">
                      {item.actorName}
                    </span>
                  ) : null}
                  {item.available ? (
                    <Link
                      href={item.link}
                      onClick={() => void markSingleRead(item)}
                      className="text-[15px] font-medium text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                    >
                      {item.title}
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
                  {new Date(item.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
                </p>
              </div>

              {!item.readAt ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  loading={busyId === item.id}
                  onClick={() => void markSingleRead(item)}
                >
                  标为已读
                </Button>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
