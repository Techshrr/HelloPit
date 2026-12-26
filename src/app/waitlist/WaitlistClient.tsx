"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3 text-sm text-[var(--color-text)]"
        >
          {doneMessage}
        </div>
        <Link href="/" className="inline-block text-sm text-[var(--color-accent)] hover:underline">
          返回首页
        </Link>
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

      <Field id="waitlist-reason" label="申请理由" required hint="至少 10 个字，简要介绍你感兴趣的话题">
        {(p) => (
          <Textarea
            {...p}
            name="reason"
            rows={4}
            minLength={10}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
      </Field>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-md border border-[var(--color-danger-line)] bg-[var(--color-danger-soft)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" className="w-full" loading={loading}>
        提交候补申请
      </Button>

      <div className="flex justify-between text-sm text-[var(--color-text-muted)]">
        <Link href="/register" className="hover:text-[var(--color-text)] hover:underline">
          我有邀请码
        </Link>
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
