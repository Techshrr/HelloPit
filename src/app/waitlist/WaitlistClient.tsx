"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button, Field, Input, Textarea } from "@/ui/primitives";

export function WaitlistClient() {
  const [csrf, setCsrf] = useState("");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => {});
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/invites/waitlist", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          email: email.trim(),
          reason: reason.trim(),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { message: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "提交失败，请检查填写内容（理由至少 10 字）");
        return;
      }
      setDoneMessage(json.data?.message ?? "若该地址可用，我们会发送下一步确认邮件，请查收收件箱。");
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  if (doneMessage) {
    return (
      <div className="space-y-4">
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--text)]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>{doneMessage}</span>
        </div>
        <div className="border-t border-[var(--border)] pt-4 text-center text-[13px]">
          <Link href="/" className="font-medium text-[var(--link)] no-underline hover:underline">
            返回首页
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field id="waitlist-email" label="联系邮箱" required>
        {(p) => (
          <Input
            {...p}
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
        )}
      </Field>

      <Field
        id="waitlist-reason"
        label="申请理由"
        required
        hint={`至少 10 个字，当前 ${reason.trim().length} / 500`}
      >
        {(p) => (
          <Textarea
            {...p}
            name="reason"
            rows={4}
            minLength={10}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="简要介绍你感兴趣的话题或希望参与的讨论方向"
          />
        )}
      </Field>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] leading-5 text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
        提交候补申请
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]">
        <Link href="/register" className="no-underline hover:text-[var(--text)] hover:underline">
          我有邀请码
        </Link>
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
