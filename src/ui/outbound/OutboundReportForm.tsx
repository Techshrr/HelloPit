"use client";

import * as React from "react";

const REASON_OPTIONS = [
  { value: "phishing", label: "钓鱼或仿冒网站" },
  { value: "download", label: "恶意下载或木马" },
  { value: "spam", label: "垃圾推广或欺诈" },
  { value: "false_positive", label: "误拦申诉" },
] as const;

export function OutboundReportForm({
  refId,
  csrfToken,
  defaultReason = "phishing",
}: {
  refId: string;
  csrfToken: string;
  defaultReason?: "phishing" | "download" | "spam" | "false_positive";
}) {
  const [open, setOpen] = React.useState(false);
  const [csrf, setCsrf] = React.useState(csrfToken);
  const [reason, setReason] = React.useState(defaultReason);
  const [detail, setDetail] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    let active = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { csrf?: string } }>)
      .then((json) => {
        if (active && json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setResult(null);
    try {
      const res = await fetch(`/api/outbound/${encodeURIComponent(refId)}/report`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({
          reason,
          ...(detail.trim() ? { detail: detail.trim() } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { caseId?: string };
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data?.caseId) {
        setResult({ ok: true, text: `已提交处理，案件编号：#${json.data.caseId}` });
        setDetail("");
      } else {
        setResult({ ok: false, text: json.error?.message ?? "提交失败，请登录后重试" });
      }
    } catch {
      setResult({ ok: false, text: "网络异常，请稍后重试" });
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-[12px] text-[var(--muted)] underline underline-offset-2 hover:text-[var(--text)]"
      >
        {defaultReason === "false_positive" ? "提交误拦申诉" : "举报此链接"}
      </button>
    );
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="mt-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-3 text-left"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-medium text-[var(--text)]">
          {defaultReason === "false_positive" ? "提交误拦申诉" : "举报问题外链"}
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
        >
          收起
        </button>
      </div>
      <label className="mb-2 block text-[12px] text-[var(--muted)]">
        原因类别
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as typeof reason)}
          className="mt-1 block w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[13px] text-[var(--text)]"
        >
          {REASON_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mb-2 block text-[12px] text-[var(--muted)]">
        简要说明（可选，请勿填入敏感信息）
        <textarea
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          maxLength={500}
          rows={2}
          className="mt-1 block w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[13px] text-[var(--text)]"
          placeholder="例如：跳转到仿冒登录页或误判为推广域名"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={submitting}
          className="of-press of-hover-dim inline-flex min-h-[36px] items-center rounded-[var(--radius-control)] bg-[var(--accent)] px-3 text-[13px] font-medium text-[var(--on)] disabled:opacity-60 cursor-pointer"
        >
          {submitting ? "提交中…" : "提交"}
        </button>
        {result ? (
          <span
            className={`text-[12px] ${result.ok ? "text-[var(--good)]" : "text-[var(--danger)]"}`}
          >
            {result.text}
          </span>
        ) : null}
      </div>
    </form>
  );
}
