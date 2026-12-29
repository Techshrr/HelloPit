"use client";

import * as React from "react";
import Link from "next/link";
import type { ServiceChoices } from "@/contracts/account";
import { getCsrfToken } from "@/ui/forum/api-client";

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
  const [visible, setVisible] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [revision, setRevision] = React.useState(initialRevision);
  const [csrf, setCsrf] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!initiallyVisible || initialRevision > 0) return;
    let active = true;
    fetch("/api/preferences", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { revision?: number } }>)
      .then((json) => {
        if (!active) return;
        const rev = typeof json.data?.revision === "number" ? json.data.revision : 0;
        setRevision(rev);
        setVisible(rev === 0);
      })
      .catch(() => {
        if (active) setVisible(true);
      });
    return () => {
      active = false;
    };
  }, [initiallyVisible, initialRevision]);

  React.useEffect(() => {
    if (!visible) return;
    let active = true;
    getCsrfToken()
      .then((token) => {
        if (active && token) {
          setCsrf(token);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [visible]);

  const bannerRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    const root = document.documentElement;
    if (!visible) {
      root.style.setProperty("--of-cookie-banner-offset", "0px");
      return;
    }
    const updateOffset = () => {
      const h = bannerRef.current?.getBoundingClientRect().height ?? 0;
      root.style.setProperty("--of-cookie-banner-offset", `${Math.ceil(h)}px`);
    };
    updateOffset();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateOffset) : null;
    if (ro && bannerRef.current) ro.observe(bannerRef.current);
    window.addEventListener("resize", updateOffset);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateOffset);
      root.style.setProperty("--of-cookie-banner-offset", "0px");
    };
  }, [visible]);

  if (!visible) return null;

  async function saveChoices(choices: ServiceChoices) {
    setSaving(true);
    setError(null);
    try {
      const token = csrf || (await getCsrfToken().catch(() => ""));
      if (token && !csrf) setCsrf(token);
      const res = await fetch("/api/preferences", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-CSRF-Token": token } : {}),
        },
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
      ref={bannerRef}
      role="region"
      aria-label="Cookie 与隐私偏好"
      style={{ boxShadow: "0 -4px 16px rgba(15, 23, 42, 0.08)" }}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4"
    >
      <div className="mx-auto flex max-w-[1060px] flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
            className="of-press of-hover-surface inline-flex min-h-[38px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--text)] disabled:opacity-60 cursor-pointer"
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
            className="of-press of-hover-surface inline-flex min-h-[38px] items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--text)] disabled:opacity-60 cursor-pointer"
          >
            全部允许
          </button>
        </div>
      </div>
    </aside>
  );
}
