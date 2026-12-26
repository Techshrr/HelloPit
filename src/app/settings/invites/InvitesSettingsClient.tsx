"use client";

import * as React from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import type { OwnInviteSummary } from "@/modules/account/profile";
import { Badge, Button, EmptyState, Field, Input } from "@/ui/primitives";

const STATUS_LABELS: Record<
  OwnInviteSummary["status"],
  { label: string; tone: "accent" | "neutral" | "danger" }
> = {
  active: { label: "可用", tone: "accent" },
  used: { label: "已使用", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
  revoked: { label: "已撤销", tone: "danger" },
};

export function InvitesSettingsClient({
  items: initialItems,
}: {
  items: OwnInviteSummary[];
}) {
  const [items, setItems] = React.useState(initialItems);
  const [csrf, setCsrf] = React.useState("");
  const [targetEmail, setTargetEmail] = React.useState("");
  const [createdCode, setCreatedCode] = React.useState<string | null>(null);
  const [remainingQuota, setRemainingQuota] = React.useState<number | null>(null);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    async function loadCsrf() {
      try {
        const res = await fetch("/api/auth/context", {
          credentials: "same-origin",
          cache: "no-store",
        });
        const json = (await res.json()) as { ok?: boolean; data?: { csrf?: string } };
        if (active && res.ok && json.ok && json.data?.csrf) {
          setCsrf(json.data.csrf);
        }
      } catch {
        // ignore
      }
    }
    void loadCsrf();
    return () => {
      active = false;
    };
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey("create");
    setErrorMessage(null);
    setStatusMessage(null);
    setCreatedCode(null);
    try {
      const payload = targetEmail.trim() ? { email: targetEmail.trim() } : {};
      const res = await fetch("/api/invites/my", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: {
          invite: {
            id: string;
            code: string;
            status: OwnInviteSummary["status"];
            maxUses: number;
            usedCount: number;
            expiresAt: string;
          };
          remainingMonthlyQuota: number;
        };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "生成邀请码失败，请确认是否满足发码资格");
      }
      const created = json.data.invite;
      setCreatedCode(created.code);
      setRemainingQuota(json.data.remainingMonthlyQuota);
      setTargetEmail("");
      setItems((prev) => [
        {
          id: created.id,
          status: created.status,
          maxUses: created.maxUses,
          usedCount: created.usedCount,
          expiresAt: created.expiresAt,
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setStatusMessage("邀请码已生成，请立即复制保存（明文仅展示这一次）。");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "生成失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRevoke(id: string) {
    if (busyKey) return;
    setBusyKey(`revoke-${id}`);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/invites/my/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "撤销邀请码失败");
      }
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status: "revoked" } : item)),
      );
      setStatusMessage(`已撤销邀请码 #${id}。`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "撤销失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCopy() {
    if (!createdCode) return;
    try {
      await navigator.clipboard.writeText(createdCode);
      setStatusMessage("已复制邀请码到剪贴板。");
    } catch {
      setStatusMessage("请手动选中并复制上方邀请码。");
    }
  }

  return (
    <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-6">
      <h1 className="m-0 text-[20px] font-semibold text-[var(--text)]">我的邀请码</h1>
      <p className="m-0 mt-1 mb-5 text-[13px] text-[var(--muted)]">
        注册满 30 日且获赞 ≥10、信誉正常时，每自然月最多可生成 3 枚单次邀请码（7 日有效）。历史明文不落库、不回显。
      </p>

      <form
        onSubmit={(e) => void handleCreate(e)}
        className="mb-6 flex max-w-[520px] flex-col gap-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--canvas)] p-4"
      >
        <Field
          id="invite-target-email"
          label="定向邮箱（可选）"
          hint="留空则生成通用单次码；填写后仅限该邮箱完成注册"
        >
          {(props) => (
            <Input
              {...props}
              type="email"
              placeholder="friend@example.com"
              value={targetEmail}
              onChange={(e) => setTargetEmail(e.target.value)}
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={busyKey === "create"}
            loadingLabel="正在生成…"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            生成个人邀请码
          </Button>
          {remainingQuota !== null ? (
            <span className="text-[12px] text-[var(--muted)] tabular-nums">
              本月剩余配额：{remainingQuota}
            </span>
          ) : null}
        </div>
      </form>

      {createdCode ? (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--accent-soft)] px-4 py-3">
          <div className="min-w-0">
            <p className="m-0 text-[12px] text-[var(--accent-text)]">
              新邀请码（仅显示一次，关闭页面后不可找回）：
            </p>
            <code className="mt-1 block break-all font-mono text-[15px] font-semibold text-[var(--text)]">
              {createdCode}
            </code>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void handleCopy()}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            复制
          </Button>
        </div>
      ) : null}

      {statusMessage ? (
        <p role="status" aria-live="polite" className="m-0 mb-3 text-[13px] text-[var(--accent-text)]">
          {statusMessage}
        </p>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="m-0 mb-3 text-[13px] text-[var(--danger)]">
          {errorMessage}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title="还没有生成过邀请码"
          description="符合社区准入条件并创建个人邀请码后，会在此显示使用状态与过期时间。"
        />
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--border)]">
          <table className="w-full border-collapse text-left text-[14px]">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--canvas)] text-[13px] text-[var(--muted)]">
                <th className="px-4 py-2.5 font-medium">编号</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="px-4 py-2.5 font-medium">已用 / 上限</th>
                <th className="px-4 py-2.5 font-medium">过期时间</th>
                <th className="px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] tabular-nums">
              {items.map((item) => {
                const status = STATUS_LABELS[item.status];
                return (
                  <tr key={item.id}>
                    <td className="px-4 py-3 font-mono text-[13px] text-[var(--text)]">#{item.id}</td>
                    <td className="px-4 py-3">
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </td>
                    <td className="px-4 py-3 text-[var(--text)]">
                      {item.usedCount} / {item.maxUses}
                    </td>
                    <td className="px-4 py-3 text-[var(--muted)]">
                      {item.expiresAt.slice(0, 16).replace("T", " ")}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {item.status === "active" ? (
                        <Button
                          variant="danger"
                          size="sm"
                          loading={busyKey === `revoke-${item.id}`}
                          onClick={() => void handleRevoke(item.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          撤销
                        </Button>
                      ) : (
                        <span className="text-[12px] text-[var(--muted)]">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
