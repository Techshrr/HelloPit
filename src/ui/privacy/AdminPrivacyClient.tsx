"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/ui/primitives";
import {
  formatShortDate,
  privacyKindLabel,
  privacyStatusLabel,
  privacyStatusTone,
  type AdminBadgeTone,
} from "@/ui/admin/format";

interface PrivacyTicketRow {
  id: string;
  userId: string;
  username: string;
  kind: string;
  status: string;
  dueAt: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

const ACTION_LABELS: Record<"start" | "complete" | "cancel", string> = {
  start: "开始处理",
  complete: "标记完成",
  cancel: "取消工单",
};

function renderPrivacyStatusLabel(status: string): string {
  return status === "queued" ? "排队中" : privacyStatusLabel(status);
}

function renderPrivacyStatusTone(status: string): AdminBadgeTone {
  return status === "queued" ? "warn" : privacyStatusTone(status);
}

export function AdminPrivacyClient() {
  const toast = useToast();
  const [items, setItems] = React.useState<PrivacyTicketRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);

  const loadTickets = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ items: PrivacyTicketRow[] }>("/api/admin/privacy", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setItems(Array.isArray(res.data.items) ? res.data.items : []);
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadTickets();
    });
    return () => {
      active = false;
    };
  }, [loadTickets]);

  async function applyAction(id: string, action: "start" | "complete" | "cancel") {
    setBusy(true);
    setMessage(null);
    const actionLabel = ACTION_LABELS[action];
    const res = await apiRequest(`/api/admin/privacy/${encodeURIComponent(id)}/action`, {
      method: "POST",
      body: { action, reason: `后台隐私工单：${actionLabel}` },
      idempotencyKey: makeIdempotencyKey("privact"),
    });
    setBusy(false);
    if (res.ok) {
      const text = `工单 #${id} 已执行「${actionLabel}」。`;
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      await loadTickets();
    } else {
      setMessage({ ok: false, text: res.message || "操作失败" });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="of-num text-[13px] text-[var(--muted)]">共 {items.length} 条隐私工单</span>
        <Button variant="secondary" size="sm" onClick={() => void loadTickets()} loading={loading}>
          <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>刷新</span>
        </Button>
      </div>

      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载隐私工单失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void loadTickets()}>重试</Button>}
          />
        ) : loading && items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载隐私工单…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无隐私工单" description="当前没有数据导出或账号注销申请。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>工单</TableHead>
                <TableHead>用户</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>到期时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="of-num whitespace-nowrap font-mono">#{item.id}</TableCell>
                  <TableCell className="whitespace-nowrap">@{item.username}</TableCell>
                  <TableCell className="whitespace-nowrap">{privacyKindLabel(item.kind)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={renderPrivacyStatusTone(item.status)}>
                      {renderPrivacyStatusLabel(item.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(item.dueAt ?? item.expiresAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="flex flex-wrap gap-1.5">
                      {item.status === "queued" ? (
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void applyAction(item.id, "start")}>
                          开始处理
                        </Button>
                      ) : null}
                      {["queued", "processing"].includes(item.status) ? (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void applyAction(item.id, "cancel")}>
                          取消
                        </Button>
                      ) : (
                        <span className="text-[12px] text-[var(--muted)]">—</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
