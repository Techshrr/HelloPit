"use client";

import * as React from "react";
import Link from "next/link";
import type { ServiceChoices } from "@/contracts/account";

const DEFAULT_DENIED: ServiceChoices = {
  identityPrompt: false,
  telemetry: false,
  analytics: false,
};

/**
 * 轻量隐私与 Cookie 偏好横幅（docs/11）：
 * - 默认拒绝
 * - 「全部拒绝」与「全部允许」同等可见、同等权重
 * - 缺有效选择时不加载任何可选分析/遥测
 */
export function CookieConsentBanner({
  initialRevision = 0,
  initiallyVisible = true,
}: {
  initialRevision?: number;
  initiallyVisible?: boolean;
}) {
  const [visible, setVisible] = React.useState(initiallyVisible && initialRevision === 0);
  const [saving, setSaving] = React.useState(false);
  const [revision, setRevision] = React.useState(initialRevision);
  const [error, setError] = React.useState<string | null>(null);

  if (!visible) return null;

  async function saveChoices(choices: ServiceChoices) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choices, revision }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { revision?: number };
        error?: { message?: string };
      };
      if (res.ok && json.ok) {
        setRevision(json.data?.revision ?? revision + 1);
        setVisible(false);
      } else {
        setError(json.error?.message ?? "保存失败，请重试");
      }
    } catch {
      setError("网络异常，偏好未保存（默认保持拒绝）");
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside
      role="region"
      aria-label="Cookie 与隐私偏好"
      className="fixed right-4 bottom-4 left-4 z-50 mx-auto max-w-[680px] rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-lg"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1 text-[13px] leading-5 text-[var(--text)]">
          <p className="m-0 font-medium">我们仅在必要时使用 Cookie</p>
          <p className="m-0 text-[var(--muted)]">
            可选分析、遥测与快捷登录提示默认关闭。你可以随时在
            <Link href="/legal/cookies" className="mx-1 underline underline-offset-2">
              Cookie 说明
            </Link>
            或隐私设置中更改。
          </p>
          {error ? <p className="m-0 text-[12px] text-[var(--danger)]">{error}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveChoices(DEFAULT_DENIED)}
            className="inline-flex min-h-[38px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-2)] disabled:opacity-60"
          >
            全部拒绝
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              void saveChoices({
                identityPrompt: true,
                telemetry: true,
                analytics: true,
              })
            }
            className="inline-flex min-h-[38px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-2)] disabled:opacity-60"
          >
            全部允许
          </button>
        </div>
      </div>
    </aside>
  );
}
