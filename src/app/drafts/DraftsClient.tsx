"use client";

import * as React from "react";
import Link from "next/link";
import { FileText, Trash2 } from "lucide-react";
import type { DraftListItem } from "@/modules/community-read";
import { apiRequest } from "@/ui/forum";
import { Badge, Button, buttonClasses, Dialog, EmptyState, useToast } from "@/ui/primitives";

function draftContextHref(context: string): string {
  if (context === "new-topic") return "/new";
  if (context.startsWith("edit-topic:")) {
    const id = context.slice("edit-topic:".length);
    return `/t/${encodeURIComponent(id)}/edit`;
  }
  if (context.startsWith("reply:")) {
    const topicId = context.slice("reply:".length).split(":")[0] ?? "";
    return `/t/${encodeURIComponent(topicId)}#reply-editor`;
  }
  return "/new";
}

function draftContextLabel(context: string): string {
  if (context === "new-topic") return "新主题草稿";
  if (context.startsWith("edit-topic:")) return "编辑主题草稿";
  if (context.startsWith("reply:")) return "回复草稿";
  return context;
}

export function DraftsClient({ initialItems }: { initialItems: DraftListItem[] }) {
  const { push } = useToast();
  const [items, setItems] = React.useState(initialItems);
  const [deleteTarget, setDeleteTarget] = React.useState<DraftListItem | null>(null);
  const [busy, setBusy] = React.useState(false);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    const res = await apiRequest<{ ok: boolean }>(
      `/api/drafts/${encodeURIComponent(deleteTarget.context)}`,
      { method: "DELETE" },
    );
    setBusy(false);
    if (!res.ok) {
      push({ tone: "danger", title: "删除失败", description: res.message });
      return;
    }
    setItems((prev) => prev.filter((item) => item.id !== deleteTarget.id));
    setDeleteTarget(null);
    push({ tone: "success", title: "草稿已删除" });
  };

  if (items.length === 0) {
    return (
      <div className="of-panel">
        <EmptyState
          title="没有未完成的草稿"
          description="编辑主题或回复时，停止输入 2 秒会自动保存至云端草稿箱（保留 30 天）。"
          action={
            <Link href="/new" className={buttonClasses({ variant: "primary" })}>
              撰写新主题
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <>
      <div className="of-panel divide-y divide-[var(--border)] overflow-hidden">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <FileText className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.8} aria-hidden="true" />
                <Link
                  href={draftContextHref(item.context)}
                  className="text-[15px] font-medium text-[var(--text)] of-hover-link"
                >
                  {item.title}
                </Link>
                <Badge tone="neutral">{draftContextLabel(item.context)}</Badge>
                <Badge tone="neutral">v{item.version}</Badge>
              </div>
              {item.excerpt ? (
                <p className="m-0 line-clamp-2 text-[13px] text-[var(--muted)]">
                  {item.excerpt}
                </p>
              ) : null}
              <p className="m-0 text-[12px] text-[var(--muted)]">
                更新于 {new Date(item.updatedAtIso).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Link
                href={draftContextHref(item.context)}
                className={buttonClasses({ variant: "secondary", size: "sm" })}
              >
                继续编辑
              </Link>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`删除草稿 ${item.title}`}
                onClick={() => setDeleteTarget(item)}
              >
                <Trash2 className="h-4 w-4 text-[var(--danger)]" strokeWidth={1.8} aria-hidden="true" />
                <span className="text-[var(--danger)]">删除</span>
              </Button>
            </div>
          </div>
        ))}
      </div>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="确认删除草稿"
        description="草稿删除后无法恢复，也不会影响已发布的主题或回复。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void confirmDelete()}>
              确认删除
            </Button>
          </>
        }
      >
        <p className="m-0 text-[14px] text-[var(--text)]">
          即将删除：{deleteTarget?.title}
        </p>
      </Dialog>
    </>
  );
}
