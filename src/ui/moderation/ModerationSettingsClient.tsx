"use client";

import * as React from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState } from "@/ui/primitives";

export interface AppointmentItem {
  id: string;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  state: string;
  permissions: string[];
  startsAt: string;
  endsAt: string;
  acceptUntil: string;
  acceptedAt: string | null;
  publicNote: string | null;
  pendingRenewal: { challengeId: string; endsAt: string; expiresAt: string } | null;
}

const STATE_MAP: Record<string, { label: string; tone: "neutral" | "good" | "warn" | "danger" }> = {
  invited: { label: "待接受", tone: "warn" },
  active: { label: "在任", tone: "good" },
  suspended: { label: "已暂停", tone: "warn" },
  expired: { label: "已到期", tone: "neutral" },
  revoked: { label: "已撤销", tone: "danger" },
  declined: { label: "已拒绝", tone: "neutral" },
};

const PERM_LABELS: Record<string, string> = {
  review: "审核",
  lock: "锁定",
  report: "举报处理",
  move: "移区",
  pin: "置顶",
  feature: "加精",
  resolve: "采纳代处",
  mute: "分区禁言",
};

function fmt(iso: string): string {
  return iso.slice(0, 10);
}

export function ModerationSettingsClient({
  initialMfaEnabled,
  initialItems,
}: {
  initialMfaEnabled: boolean;
  initialItems: AppointmentItem[];
}) {
  const [items, setItems] = React.useState(initialItems);
  const [mfaEnabled, setMfaEnabled] = React.useState(initialMfaEnabled);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const reload = async () => {
    const res = await apiRequest<{ mfaEnabled: boolean; items: AppointmentItem[] }>(
      "/api/account/moderation",
      { method: "GET" },
    );
    if (res.ok) {
      setMfaEnabled(res.data.mfaEnabled);
      setItems(res.data.items);
    }
  };

  const respond = async (scopeId: string, accept: boolean) => {
    setError(null);
    setNotice(null);
    setBusyId(scopeId);
    const res = await apiRequest(`/api/account/moderation/${scopeId}/respond`, {
      method: "POST",
      body: { accept },
    });
    setBusyId(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNotice(accept ? "已接受任命。出于安全要求，请重新登录后进入版主工作台。" : "已拒绝该任命邀请。");
    await reload();
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-[20px] font-semibold text-[var(--text)]">版主任命与辖区</h1>
        <p className="text-[14px] text-[var(--muted)]">
          查看你在各个分区的任命邀请、生效权限与任期。接受任命前必须启用二步验证。
        </p>
      </div>

      {!mfaEnabled ? (
        <div className="rounded-[var(--radius-card)] border border-amber-300 bg-amber-50 p-4 text-[14px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          你尚未启用二步验证（TOTP），暂时无法接受版主任命或续期。请先前往{" "}
          <Link href="/settings/security" className="font-medium underline">
            账号安全
          </Link>{" "}
          完成绑定。
        </div>
      ) : null}

      <section className="of-panel p-4 text-[13px] text-[var(--muted)] space-y-1">
        <div className="flex items-center gap-2 font-medium text-[var(--text)]">
          <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
          <span>版主规范要点</span>
        </div>
        <ul className="list-disc pl-5 space-y-0.5">
          <li>遵循隐私最小化，不导出、不传播成员私密资料与举报人信息。</li>
          <li>涉及本人主题、回复、举报或同场抽奖的案件必须回避并移交。</li>
          <li>每次管理操作需填写 5–500 字原因；任期到期自动失效，不默认延期。</li>
        </ul>
      </section>

      {error ? (
        <div role="alert" className="rounded-[var(--radius-card)] border border-red-300 bg-red-50 px-4 py-3 text-[14px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="rounded-[var(--radius-card)] border border-emerald-300 bg-emerald-50 px-4 py-3 text-[14px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title="暂无版主任命记录" description="当站点所有者向你发出邀请时，会在此处显示。" />
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const st = STATE_MAP[item.state] ?? { label: item.state, tone: "neutral" as const };
            return (
              <div key={item.id} className="of-panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[15px] text-[var(--text)]">{item.categoryName}</span>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  <span className="text-[12px] text-[var(--muted)]">
                    任期：{fmt(item.startsAt)} 至 {fmt(item.endsAt)}
                  </span>
                </div>
                <p className="text-[13px] text-[var(--muted)]">
                  授权权限：{item.permissions.map((p) => PERM_LABELS[p] ?? p).join("、")}
                </p>
                {item.state === "invited" ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
                    <span className="text-[12px] text-[var(--muted)]">
                      接受截止：{fmt(item.acceptUntil)}
                    </span>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={busyId === item.id || !mfaEnabled}
                        onClick={() => void respond(item.id, true)}
                      >
                        接受任命
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId === item.id}
                        onClick={() => void respond(item.id, false)}
                      >
                        拒绝
                      </Button>
                    </div>
                  </div>
                ) : null}
                {item.state === "active" && item.pendingRenewal ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
                    <span className="text-[13px] text-[var(--text)]">
                      待确认续期至：{fmt(item.pendingRenewal.endsAt)}
                    </span>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={busyId === item.id || !mfaEnabled}
                        onClick={() => void respond(item.id, true)}
                      >
                        确认续期
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busyId === item.id}
                        onClick={() => void respond(item.id, false)}
                      >
                        拒绝续期
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
