"use client";

import * as React from "react";
import Link from "next/link";
import type { ClaimTaskResultDto, TaskListItemDto } from "@/modules/tasks";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState } from "@/ui/primitives";

const TYPE_TABS = [
  { key: "all", label: "全部", type: undefined },
  { key: "once", label: "新手任务", type: "once" },
  { key: "day", label: "每日任务", type: "day" },
  { key: "lifetime", label: "成就任务", type: "lifetime" },
  { key: "claimed", label: "已完成", type: "claimed" },
] as const;

export function TasksClient({
  initialItems,
  initialType,
  readOnly = false,
}: {
  initialItems: TaskListItemDto[];
  initialType?: "once" | "day" | "lifetime" | "claimed";
  readOnly?: boolean;
}) {
  const [items, setItems] = React.useState(initialItems);
  const [claimingId, setClaimingId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: "ok" | "error"; text: string } | null>(
    null,
  );

  async function handleClaim(item: TaskListItemDto) {
    if (claimingId) return;
    setClaimingId(item.id);
    setFeedback(null);
    const res = await apiRequest<ClaimTaskResultDto>(
      `/api/tasks/${encodeURIComponent(item.id)}/claim`,
      { method: "POST" },
    );
    setClaimingId(null);

    if (!res.ok) {
      setFeedback({ tone: "error", text: res.message });
      return;
    }

    setItems((prev) =>
      prev.map((row) =>
        row.id === item.id ? { ...row, state: "claimed" } : row,
      ),
    );
    if (res.data.state === "already_claimed") {
      setFeedback({ tone: "ok", text: `「${item.title}」此前已领取。` });
    } else {
      const badgeHint = res.data.badgeSlug ? `，并解锁徽章「${res.data.badgeSlug}」` : "";
      setFeedback({
        tone: "ok",
        text: `已领取「${item.title}」奖励：+${res.data.xp} XP${badgeHint}。`,
      });
    }
  }

  return (
    <div className="space-y-4">
      {!readOnly ? (
        <div className="flex flex-wrap items-center gap-2">
          {TYPE_TABS.map((tab) => {
            const active = initialType === tab.type;
            const href = tab.type ? `/tasks?type=${tab.type}` : "/tasks";
            return (
              <Link
                key={tab.key}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`of-press inline-flex min-h-[38px] items-center rounded-[var(--radius-control)] border px-3 text-[13px] no-underline ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] of-hover-surface"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-3 py-2 text-[13px] ${
            feedback.tone === "ok"
              ? "border-[var(--mod-border)] bg-[var(--mod-bg)] text-[var(--mod-text)]"
              : "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      <section className="of-panel divide-y divide-[var(--border)]">
        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={readOnly ? "暂无历史已完成任务" : "当前页签暂无任务"}
              description={
                readOnly
                  ? "任务中心当前已暂停，此处仅保留你的历史已完成记录。"
                  : "可切换其他页签查看进行中或已完成的任务。"
              }
            />
          </div>
        ) : (
          items.map((item) => {
            const percent =
              item.target > 0
                ? Math.min(100, Math.round((item.progress / item.target) * 100))
                : 0;
            const periodLabel =
              item.periodType === "day"
                ? "每日任务"
                : item.periodType === "once"
                  ? "新手任务"
                  : "成就任务";

            return (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
                      {item.title}
                    </h2>
                    <Badge tone="neutral">{periodLabel}</Badge>
                    <Badge tone="good">+{item.rewardXp} XP</Badge>
                    {item.badgeSlug ? (
                      <Badge tone="link">徽章: {item.badgeSlug}</Badge>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--muted)] of-num">
                    <span>
                      进度 {item.progress} / {item.target}
                    </span>
                    {item.expiresAt ? (
                      <span>
                        截止 {new Date(item.expiresAt).toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}
                      </span>
                    ) : null}
                  </div>

                  <div className="h-1.5 w-full max-w-[320px] overflow-hidden rounded-full bg-[var(--soft)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent)]"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>

                <div className="shrink-0 flex items-center gap-2">
                  {!readOnly && item.state === "claimable" ? (
                    <Button
                      variant="primary"
                      size="sm"
                      loading={claimingId === item.id}
                      onClick={() => void handleClaim(item)}
                    >
                      领取 +{item.rewardXp} XP
                    </Button>
                  ) : item.state === "claimed" ? (
                    <span className="text-[13px] font-medium text-[var(--good)]">
                      已领取
                    </span>
                  ) : item.state === "expired" ? (
                    <span className="text-[13px] text-[var(--muted)]">
                      已过期
                    </span>
                  ) : item.state === "reversed" ? (
                    <span className="text-[13px] text-[var(--danger)]">
                      已撤销
                    </span>
                  ) : !readOnly && item.action ? (
                    <Link
                      href={item.action}
                      className="of-press of-hover-surface inline-flex min-h-[38px] items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[13px] font-medium text-[var(--text)] no-underline"
                    >
                      去完成
                    </Link>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
