"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff, LockKeyhole } from "lucide-react";
import { Button, Field, Input } from "@/ui/primitives";

export function ResetPasswordClient() {
  const [csrf, setCsrf] = useState("");
  const [token, setToken] = useState("");
  const [autoCapturedToken, setAutoCapturedToken] = useState(false);
  const [manualTokenMode, setManualTokenMode] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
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

    // 从 URL fragment 读取重置令牌后立即清理地址栏，避免 Referer / 历史记录 / 截图泄露
    const hash = window.location.hash;
    if (hash && hash.includes("token=")) {
      const params = new URLSearchParams(hash.slice(1));
      const extracted = params.get("token")?.trim() ?? "";
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (extracted) {
        queueMicrotask(() => {
          setToken(extracted);
          setAutoCapturedToken(true);
          setManualTokenMode(false);
          setShowToken(false);
        });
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
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--text)]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>密码已重置，所有旧设备会话已退出，请使用新密码重新登录。</span>
        </div>
        <div className="border-t border-[var(--border)] pt-4 text-center text-[13px]">
          <Link href="/login" className="font-medium text-[var(--link)] no-underline hover:underline">
            前往登录
          </Link>
        </div>
      </div>
    );
  }

  const showProtectedBanner = autoCapturedToken && !manualTokenMode && Boolean(token);

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {showProtectedBanner ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--text)]"
        >
          <div className="flex min-w-0 items-start gap-2">
            <LockKeyhole
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="m-0 font-medium text-[var(--text)]">
                已从安全链接自动读取重置令牌，已隐藏保护
              </p>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                为防止截图或录屏泄露，地址栏与明文已自动清除。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setManualTokenMode(true);
              setShowToken(false);
            }}
            className="shrink-0 cursor-pointer whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] font-medium text-[var(--link)] hover:bg-[var(--surface)] hover:underline"
          >
            改用手动输入
          </button>
        </div>
      ) : (
        <Field
          id="reset-token"
          label="重置令牌"
          required
          hint="令牌默认掩码隐藏，可粘贴邮件链接 #token= 后的内容"
        >
          {(p) => (
            <div className="relative">
              <Input
                {...p}
                name="token"
                type={showToken ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="粘贴重置令牌"
                className="pr-16 font-mono text-[14px]"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute inset-y-0 right-1.5 my-1 inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
                aria-label={showToken ? "隐藏重置令牌" : "显示重置令牌"}
                aria-pressed={showToken}
              >
                {showToken ? (
                  <EyeOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>{showToken ? "隐藏" : "显示"}</span>
              </button>
            </div>
          )}
        </Field>
      )}

      <Field id="reset-password" label="新密码" required hint="至少 15 个字符，支持空格与粘贴">
        {(p) => (
          <div className="relative">
            <Input
              {...p}
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pr-16"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-1.5 my-1 flex items-center rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
              aria-label={showPassword ? "隐藏新密码" : "显示新密码"}
              aria-pressed={showPassword}
            >
              {showPassword ? "隐藏" : "显示"}
            </button>
          </div>
        )}
      </Field>

      <Field id="reset-confirm" label="确认新密码" required>
        {(p) => (
          <div className="relative">
            <Input
              {...p}
              name="confirm"
              type={showConfirm ? "text" : "password"}
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="pr-16"
            />
            <button
              type="button"
              onClick={() => setShowConfirm((v) => !v)}
              className="absolute inset-y-0 right-1.5 my-1 flex items-center rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
              aria-label={showConfirm ? "隐藏确认密码" : "显示确认密码"}
              aria-pressed={showConfirm}
            >
              {showConfirm ? "隐藏" : "显示"}
            </button>
          </div>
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
        保存新密码
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]">
        <Link href="/forgot-password" className="no-underline hover:text-[var(--text)] hover:underline">
          重新申请重置
        </Link>
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
