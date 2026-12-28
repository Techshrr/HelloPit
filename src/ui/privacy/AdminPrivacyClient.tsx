"use client";

import * as React from "react";
import { Badge, Button } from "@/ui/primitives";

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

export function AdminPrivacyClient() {
  const [csrf, setCsrf] = React.useState("");
  const [items, setItems] = React.useState<PrivacyTicketRow[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);

  const loadTickets = React.useCallback(async () => {
    const res = await fetch("/api/admin/privacy", { cache: "no-store" });
    const json = (await res.json()) as { ok?: boolean; data?: { items: PrivacyTicketRow[] } };
    if (res.ok && json.ok && json.data) {
      setItems(json.data.items);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { csrf?: string } }>)
      .then((json) => {
        if (active && json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => undefined);
    fetch("/api/admin/privacy", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { items: PrivacyTicketRow[] } }>)
      .then((json) => {
        if (active && json.ok && json.data) setItems(json.data.items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function applyAction(id: string, action: "start" | "complete" | "cancel") {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/privacy/${encodeURIComponent(id)}/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ action, reason: `后台隐私工单处理：${action}` }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (res.ok && json.ok) {
        setMessage({ ok: true, text: `工单 #${id} 已更新。` });
        await loadTickets();
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "操作失败" });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="border-b border-[var(--border)] text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5">工单</th>
              <th className="px-4 py-2.5">用户</th>
              <th className="px-4 py-2.5">类型</th>
              <th className="px-4 py-2.5">状态</th>
              <th className="px-4 py-2.5">到期时间</th>
              <th className="px-4 py-2.5">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">暂无隐私工单</td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id} className="border-b border-[var(--border)] last:border-b-0">
                  <td className="px-4 py-2.5 font-mono">#{item.id}</td>
                  <td className="px-4 py-2.5">{item.username}</td>
                  <td className="px-4 py-2.5">{item.kind === "export" ? "数据导出" : "账号注销"}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={item.status === "queued" ? "accent" : "neutral"}>{item.status}</Badge>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[12px]">
                    {item.dueAt ? item.dueAt.slice(0, 10) : "-"}
                  </td>
                  <td className="px-4 py-2.5">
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
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
