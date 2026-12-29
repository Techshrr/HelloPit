"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PenLine, Trash2 } from "lucide-react";
import type { MyPostListItem } from "@/modules/notifications";
import { apiRequest } from "@/ui/forum";
import { Badge, Button, buttonClasses, Dialog, EmptyState, useToast } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

const STATUS_TABS = [
  { key: "", label: "全部" },
  { key: "published", label: "已发布" },
  { key: "pending_review", label: "待审核" },
  { key: "rejected", label: "已退回" },
  { key: "solved", label: "已解决" },
  { key: "withdrawn", label: "已撤回" },
] as const;

const REQUEST_KIND_LABELS: Record<string, string> = {
  lock: "申请锁定",
  unlock: "申请解锁",
  remove: "申请移除",
  move: "申请移区",
  pin: "申请置顶",
  feature: "申请加精",
};

function statusBadge(status: string) {
  switch (status) {
    case "published":
      return <Badge tone="good">已发布</Badge>;
    case "pending_review":
      return <Badge tone="warn">待审核</Badge>;
    case "locked":
      return <Badge tone="neutral">已锁定</Badge>;
    case "hidden":
      return <Badge tone="danger">已隐藏</Badge>;
    case "removed":
    case "deleted":
      return <Badge tone="neutral">已撤回</Badge>;
    default:
      return <Badge tone="neutral">{status}</Badge>;
  }
}

export interface MyTopicRequestRow {
  id: string;
  topicId: string;
  topicTitle: string;
  kind: string;
  targetCategoryName: string | null;
  status: "submitted" | "accepted" | "rejected" | "withdrawn";
  reason: string;
  decisionReason: string | null;
  createdAt: string;
}

export function MyPostsClient({
  initialItems,
  activeStatus,
}: {
  initialItems: MyPostListItem[];
  activeStatus: string;
}) {
  const router = useRouter();
  const { push } = useToast();
  const [items, setItems] = React.useState(initialItems);
  const [withdrawTarget, setWithdrawTarget] = React.useState<MyPostListItem | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [requests, setRequests] = React.useState<MyTopicRequestRow[]>([]);
  const [reqBusyId, setReqBusyId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    void apiRequest<{ items: MyTopicRequestRow[] }>("/api/account/topic-requests", {
      method: "GET",
    }).then((res) => {
      if (alive && res.ok && Array.isArray(res.data.items)) {
        setRequests(res.data.items);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  const handleWithdrawRequest = async (id: string) => {
    setReqBusyId(id);
    const res = await apiRequest<{ ok: boolean }>(
      `/api/account/topic-requests/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    setReqBusyId(null);
    if (!res.ok) {
      push({ tone: "danger", title: "撤销申请失败", description: res.message });
      return;
    }
    setRequests((prev) =>
      prev.map((row) => (row.id === id ? { ...row, status: "withdrawn" } : row)),
    );
    push({ tone: "success", title: "已撤销主题管理申请" });
  };

  const confirmWithdraw = async () => {
    if (!withdrawTarget) return;
    setBusy(true);
    const res = await apiRequest<{ ok: boolean }>(
      `/api/topics/${encodeURIComponent(withdrawTarget.id)}`,
      { method: "DELETE" },
    );
    setBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "撤回失败", description: res.message });
      return;
    }
    setItems((prev) => prev.filter((i) => i.id !== withdrawTarget.id));
    setWithdrawTarget(null);
    push({ tone: "success", title: "主题已撤回" });
    router.refresh();
  };

  return (
    <div className="space-y-4">
      <div className="of-panel overflow-hidden">
        <nav aria-label="稿件状态筛选" className="flex flex-wrap items-center gap-1 border-b border-[var(--border)] px-3 py-2">
          {STATUS_TABS.map((tab) => {
            const active = activeStatus === tab.key;
            const href = tab.key ? `/me/posts?status=${tab.key}` : "/me/posts";
            return (
              <Link
                key={tab.key || "all"}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "rounded-[6px] px-3 py-1.5 text-[13px] whitespace-nowrap",
                  active
                    ? "bg-[var(--soft)] font-semibold text-[var(--text)]"
                    : "text-[var(--muted)] of-hover-surface",
                )}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>

        {items.length === 0 ? (
          <EmptyState
            title="当前筛选下没有稿件"
            description="你可以发布新主题，或切换上方状态标签查看。"
            action={
              <Link href="/new" className={buttonClasses({ variant: "primary" })}>
                <PenLine className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>发布主题</span>
              </Link>
            }
          />
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {items.map((post) => (
              <div
                key={post.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={post.link}
                      className="text-[15px] font-medium text-[var(--text)] of-hover-link [overflow-wrap:anywhere]"
                    >
                      {post.title}
                    </Link>
                    {statusBadge(post.status)}
                    {post.acceptedId ? <Badge tone="good">已解决</Badge> : null}
                  </div>
                  <p className="of-num m-0 text-[12px] text-[var(--muted)]">
                    {post.categoryName} · {post.replyCount} 条回复 · 更新于{" "}
                    {new Date(post.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {post.canEdit ? (
                    <Link
                      href={`/t/${encodeURIComponent(post.id)}/edit`}
                      className={buttonClasses({ variant: "secondary", size: "sm" })}
                    >
                      编辑
                    </Link>
                  ) : null}
                  {post.canWithdraw ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setWithdrawTarget(post)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-[var(--danger)]" aria-hidden="true" />
                      <span className="text-[var(--danger)]">撤回</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {requests.length > 0 ? (
        <section aria-label="我的主题管理申请" className="of-panel overflow-hidden">
          <div className="border-b border-[var(--border)] px-4 py-3 sm:px-5">
            <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">我的主题管理申请</h2>
            <p className="mt-0.5 mb-0 text-[12px] text-[var(--muted)]">
              向版主发起的锁帖、置顶、精华、移动或移除申请记录。
            </p>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {requests.map((req) => (
              <div
                key={req.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/t/${encodeURIComponent(req.topicId)}`}
                      className="text-[14px] font-medium text-[var(--text)] of-hover-link"
                    >
                      {req.topicTitle}
                    </Link>
                    <Badge tone="neutral">{REQUEST_KIND_LABELS[req.kind] ?? "管理申请"}</Badge>
                    <Badge
                      tone={
                        req.status === "accepted"
                          ? "good"
                          : req.status === "rejected"
                            ? "danger"
                            : req.status === "withdrawn"
                              ? "neutral"
                              : "warn"
                      }
                    >
                      {req.status === "submitted"
                        ? "处理中"
                        : req.status === "accepted"
                          ? "已通过"
                          : req.status === "rejected"
                            ? "已驳回"
                            : "已撤回"}
                    </Badge>
                  </div>
                  <p className="m-0 text-[12px] text-[var(--muted)]">
                    申请原因：{req.reason}
                    {req.targetCategoryName ? ` · 目标分区：${req.targetCategoryName}` : ""}
                    {req.decisionReason ? ` · 处理依据：${req.decisionReason}` : ""}
                  </p>
                </div>
                {req.status === "submitted" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={reqBusyId === req.id}
                    onClick={() => void handleWithdrawRequest(req.id)}
                  >
                    撤销申请
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Dialog
        open={Boolean(withdrawTarget)}
        onOpenChange={(next) => {
          if (!next) setWithdrawTarget(null);
        }}
        title="确认撤回主题"
        description="仅在主题无他人回复时支持直接撤回。有回复的主题请申请版主协助处理。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setWithdrawTarget(null)}>
              取消
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void confirmWithdraw()}>
              确认撤回
            </Button>
          </>
        }
      >
        <p className="m-0 text-[14px] text-[var(--text)]">{withdrawTarget?.title}</p>
      </Dialog>
    </div>
  );
}
