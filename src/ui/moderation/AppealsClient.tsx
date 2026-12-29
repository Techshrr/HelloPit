"use client";

import * as React from "react";
import Link from "next/link";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState, Input, Textarea } from "@/ui/primitives";

export interface AppealListItem {
  id: string;
  caseId: string;
  caseKind: string;
  statement: string;
  status: string;
  result: string | null;
  createdAt: string;
}

export function AppealsClient({ initialItems }: { initialItems: AppealListItem[] }) {
  const [items, setItems] = React.useState(initialItems);
  const [caseId, setCaseId] = React.useState("");
  const [statement, setStatement] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    const res = await apiRequest<{ id: string; caseId: string; status: string }>("/api/appeals", {
      method: "POST",
      body: { caseId: caseId.trim(), statement: statement.trim() },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice("申诉已提交，将由与原裁决无关的管理员复核。");
    setCaseId("");
    setStatement("");
    const listRes = await apiRequest<{ items: AppealListItem[] }>("/api/appeals", { method: "GET" });
    if (listRes.ok) setItems(listRes.data.items);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-[22px] font-semibold text-[var(--text)]">我的申诉</h1>
        <p className="text-[14px] text-[var(--muted)]">
          裁决作出后 14 日内可提交一次站内申诉，由其他无冲突管理员复核。逾期仍可通过站点页脚联系邮箱说明情况。
        </p>
      </div>

      <form onSubmit={handleSubmit} className="of-panel p-5 space-y-4">
        <h2 className="text-[16px] font-semibold text-[var(--text)]">发起申诉</h2>
        <div className="space-y-1.5">
          <label htmlFor="appeal-case-id" className="block text-[13px] font-medium text-[var(--text)]">
            案件编号
          </label>
          <Input
            id="appeal-case-id"
            required
            value={caseId}
            onChange={(e) => setCaseId(e.target.value)}
            placeholder="例如：128"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="appeal-statement" className="block text-[13px] font-medium text-[var(--text)]">
            申诉说明（10–2000 字）
          </label>
          <Textarea
            id="appeal-statement"
            rows={4}
            required
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            placeholder="请客观陈述事实与理由..."
          />
        </div>
        {error ? (
          <div
            role="alert"
            className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]"
          >
            {error}
          </div>
        ) : null}
        {notice ? (
          <div
            role="status"
            className="rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2 text-[13px] text-[var(--mod-text)]"
          >
            {notice}
          </div>
        ) : null}
        <Button type="submit" disabled={busy}>
          {busy ? "提交中..." : "提交申诉"}
        </Button>
      </form>

      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[var(--text)]">历史申诉记录</h2>
        {items.length === 0 ? (
          <EmptyState title="暂无申诉记录" description="仅显示你本人发起的申诉。" />
        ) : (
          <div className="of-panel divide-y divide-[var(--border)]">
            {items.map((item) => (
              <Link
                key={item.id}
                href={`/appeals/${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 p-4 of-hover-surface"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[15px] text-[var(--text)]">
                      申诉 #{item.id}（案件 #{item.caseId}）
                    </span>
                    <Badge tone={item.result === "overturn" ? "good" : item.result === "uphold" ? "warn" : "neutral"}>
                      {item.result === "overturn" ? "已改判" : item.result === "uphold" ? "维持原判" : "复核中"}
                    </Badge>
                  </div>
                  <p className="text-[13px] text-[var(--muted)] line-clamp-2">{item.statement}</p>
                </div>
                <span className="text-[12px] text-[var(--muted)]">{item.createdAt.slice(0, 10)}</span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
