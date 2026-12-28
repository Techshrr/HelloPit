"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/ui/primitives";

interface PendingLegalDoc {
  id: string;
  slug: string;
  locale: string;
  revision: number;
  effectiveAt: string | null;
}

const SLUG_LABELS: Record<string, string> = {
  terms: "服务条款",
  privacy: "隐私政策",
  guidelines: "社区准则",
  cookies: "Cookie 说明",
  disclaimer: "免责声明",
  dmca: "版权声明",
};

/**
 * 轻量强制条款重签提醒条（仅对已登录且存在未签署强制更新条款的用户显示）：
 * - 对接 GET /api/legal/pending 与 POST /api/legal/consent
 * - 不遮挡阅读、导出、申诉、退出与注销入口
 */
export function MandatoryConsentModal({ isAuthenticated }: { isAuthenticated: boolean }) {
  const [pending, setPending] = React.useState<PendingLegalDoc[]>([]);
  const [accept, setAccept] = React.useState(false);
  const [privacyRead, setPrivacyRead] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let active = true;
    fetch("/api/legal/pending", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json() as Promise<{ ok?: boolean; data?: { pending?: PendingLegalDoc[] } }>)
      .then((json) => {
        if (active && json.ok && Array.isArray(json.data?.pending)) {
          setPending(json.data.pending);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  if (!isAuthenticated || pending.length === 0) {
    return null;
  }

  const maxRevision = pending.reduce((max, item) => Math.max(max, item.revision), 1);

  async function handleConfirm() {
    setSubmitting(true);
    setError(null);
    try {
      const ctxRes = await fetch("/api/auth/context", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const ctxJson = (await ctxRes.json().catch(() => null)) as {
        ok?: boolean;
        data?: { csrf?: string };
      } | null;
      const csrf = ctxJson?.data?.csrf ?? "";
      const res = await fetch("/api/legal/consent", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          policyIds: pending.map((item) => item.id),
          policyRevision: maxRevision,
          accept: true,
          privacyRead: true,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;
      if (res.ok && json?.ok) {
        setPending([]);
        setAccept(false);
        setPrivacyRead(false);
      } else {
        setError(json?.error?.message ?? "确认失败，请刷新页面重试");
      }
    } catch {
      setError("网络异常，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      role="region"
      aria-label="强制条款更新确认"
      className="border-b border-amber-500/40 bg-amber-500/10 px-4 py-3 text-[13px] text-[var(--text)]"
    >
      <div className="mx-auto flex max-w-[1240px] flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1">
          <p className="m-0 font-semibold">社区重要条款已更新，继续发帖或回复前请确认</p>
          <p className="m-0 text-[var(--muted)]">
            待确认文档：
            {pending.map((doc, idx) => (
              <React.Fragment key={doc.id}>
                {idx > 0 ? "、" : " "}
                <Link
                  href={`/legal/${encodeURIComponent(doc.slug)}`}
                  className="font-medium underline underline-offset-2"
                >
                  {SLUG_LABELS[doc.slug] ?? doc.slug}（r{doc.revision}）
                </Link>
              </React.Fragment>
            ))}
          </p>
          {error ? <p className="m-0 text-[12px] text-[var(--danger)]">{error}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
            <input
              type="checkbox"
              checked={accept}
              onChange={(e) => setAccept(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            <span>同意更新后的条款与准则</span>
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
            <input
              type="checkbox"
              checked={privacyRead}
              onChange={(e) => setPrivacyRead(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            <span>已阅读隐私政策</span>
          </label>
          <Button
            size="sm"
            variant="primary"
            disabled={submitting || !accept || !privacyRead}
            onClick={() => void handleConfirm()}
          >
            确认并继续
          </Button>
        </div>
      </div>
    </section>
  );
}
