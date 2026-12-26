"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Field, Input } from "@/ui/primitives";

export function ResetPasswordClient() {
  const [csrf, setCsrf] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => {});

    const hash = window.location.hash;
    if (hash && hash.includes("token=")) {
      const params = new URLSearchParams(hash.slice(1));
      const extracted = params.get("token")?.trim() ?? "";
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (extracted) {
        queueMicrotask(() => setToken(extracted));
      }
    }
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    if (!token.trim()) {
      setError("请从最新邮件打开或粘贴重置令牌");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          token: token.trim(),
          password,
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "链接已失效，请重新申请");
        return;
      }
      setDone(true);
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3 text-sm text-[var(--color-text)]"
        >
          密码已重置，所有旧设备会话已退出，请使用新密码重新登录。
        </div>
        <Link href="/login" className="inline-block text-sm font-medium text-[var(--color-accent)] hover:underline">
          前往登录
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field id="reset-token" label="重置令牌" required hint="从邮件自动填入，或手工粘贴链接尾码">
        {(p) => (
          <Input
            {...p}
            name="token"
            type="text"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        )}
      </Field>

      <Field id="reset-password" label="新密码" required hint="至少 15 个字符，支持空格与粘贴">
        {(p) => (
          <Input
            {...p}
            name="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>

      <Field id="reset-confirm" label="确认新密码" required>
        {(p) => (
          <Input
            {...p}
            name="confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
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
        保存新密码
      </Button>

      <div className="flex justify-between text-sm text-[var(--color-text-muted)]">
        <Link href="/forgot-password" className="hover:text-[var(--color-text)] hover:underline">
          重新申请重置
        </Link>
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
