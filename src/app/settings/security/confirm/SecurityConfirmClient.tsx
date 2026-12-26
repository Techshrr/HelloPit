"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Field, Input } from "@/ui/primitives";

type ConfirmMode = "email" | "setup-password";

export function SecurityConfirmClient() {
  const [csrf, setCsrf] = useState("");
  const [mode, setMode] = useState<ConfirmMode>("email");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<string | null>(null);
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
      const hashMode = params.get("mode");
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (extracted || hashMode === "setup-password") {
        queueMicrotask(() => {
          if (extracted) setToken(extracted);
          if (hashMode === "setup-password") setMode("setup-password");
        });
      }
    }
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (!token.trim()) {
      setError("请粘贴确认邮件中的令牌");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      if (mode === "email") {
        const res = await fetch("/api/auth/email/confirm", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            ...(csrf ? { "X-CSRF-Token": csrf } : {}),
          },
          body: JSON.stringify({ token: token.trim() }),
        });
        const json = (await res.json()) as { ok: boolean; error?: { message?: string } };
        if (!res.ok || !json.ok) {
          setError(json.error?.message ?? "换邮确认失败或链接已过期");
          return;
        }
        setDone("邮箱更换已完成，所有旧设备会话已退出，请使用新邮箱重新登录。");
        return;
      }

      if (password !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
      const res = await fetch("/api/auth/password/change", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ token: token.trim(), password }),
      });
      const json = (await res.json()) as { ok: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "设置密码失败，请确认近期身份认证是否有效");
        return;
      }
      setDone("登录密码设置成功，请重新登录以验证新凭据。");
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
          {done}
        </div>
        <Link href="/login" className="inline-block text-sm font-medium text-[var(--color-accent)] hover:underline">
          前往登录
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant={mode === "email" ? "primary" : "secondary"}
          onClick={() => {
            setMode("email");
            setError(null);
          }}
        >
          确认更换邮箱
        </Button>
        <Button
          type="button"
          size="sm"
          variant={mode === "setup-password" ? "primary" : "secondary"}
          onClick={() => {
            setMode("setup-password");
            setError(null);
          }}
        >
          确认设置密码
        </Button>
      </div>

      <Field id="sec-confirm-token" label="确认令牌" required>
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

      {mode === "setup-password" && (
        <>
          <Field id="sec-new-password" label="新密码" required hint="至少 15 个字符">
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
          <Field id="sec-new-password-confirm" label="确认新密码" required>
            {(p) => (
              <Input
                {...p}
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            )}
          </Field>
        </>
      )}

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
        {mode === "email" ? "确认更换邮箱" : "确认设置密码"}
      </Button>

      <div className="text-center text-sm text-[var(--color-text-muted)]">
        <Link href="/settings/security" className="hover:text-[var(--color-text)] hover:underline">
          返回安全设置
        </Link>
      </div>
    </form>
  );
}
