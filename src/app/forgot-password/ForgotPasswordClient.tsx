"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TurnstileWidget } from "@/ui/auth";
import { Button, Field, Input } from "@/ui/primitives";

export function ForgotPasswordClient({
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const [csrf, setCsrf] = useState("");
  const [email, setEmail] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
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
      const res = await fetch("/api/auth/password/forgot", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          email: email.trim(),
          ...(turnstileToken ? { turnstile: turnstileToken } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { message: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "提交失败，请检查邮箱格式");
        return;
      }
      setDoneMessage(json.data?.message ?? "若该地址可用，我们会发送下一步说明。");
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
        <Link href="/login" className="inline-block text-sm text-[var(--color-accent)] hover:underline">
          返回登录
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field id="forgot-email" label="注册邮箱" required>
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

      <TurnstileWidget
        enabled={turnstileEnabled}
        siteKey={turnstileSiteKey}
        action="password_forgot"
        onTokenChange={setTurnstileToken}
      />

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
        发送重置邮件
      </Button>

      <div className="text-center text-sm text-[var(--color-text-muted)]">
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
