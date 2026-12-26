"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Field, Input } from "@/ui/primitives";

export function VerifyEmailClient() {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [token, setToken] = useState("");
  const [maskedEmail, setMaskedEmail] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [previewChecked, setPreviewChecked] = useState(false);
  const [previewValid, setPreviewValid] = useState<boolean | null>(null);
  const [needsPendingEmail, setNeedsPendingEmail] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [pendingEmailSent, setPendingEmailSent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;

    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then((json: { ok: boolean; data?: { csrf: string } }) => {
        if (alive && json.ok && json.data?.csrf) {
          setCsrf(json.data.csrf);
        }
      })
      .catch(() => {});

    // 从 fragment 读取令牌并立即清理 URL（防 Referer/日志/历史泄漏）
    const hash = window.location.hash;
    if (hash && hash.includes("token=")) {
      const params = new URLSearchParams(hash.slice(1));
      const extracted = params.get("token")?.trim() ?? "";
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (extracted) {
        queueMicrotask(() => setToken(extracted));
        fetch(`/api/auth/verify-email?token=${encodeURIComponent(extracted)}`, {
          credentials: "same-origin",
          cache: "no-store",
        })
          .then((res) => res.json())
          .then(
            (json: {
              ok: boolean;
              data?: { valid: boolean; maskedEmail?: string; kind?: string };
            }) => {
              if (!alive) return;
              setPreviewChecked(true);
              if (json.ok && json.data?.valid) {
                setPreviewValid(true);
                setMaskedEmail(json.data.maskedEmail ?? null);
                setKind(json.data.kind ?? null);
              } else {
                setPreviewValid(false);
                setError("验证链接已失效或已被使用，请从最新邮件打开或重新申请。");
              }
            },
          )
          .catch(() => {
            if (alive) setPreviewChecked(true);
          });
        return () => {
          alive = false;
        };
      }
    }

    // 无 #token= 时检查是否存在未验证邮箱的 pending_signups（如 GitHub 隐藏邮箱 / 非 Gmail 无受信 hd）
    fetch("/api/auth/complete-signup", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          data?: { active?: boolean; emailVerified?: boolean; maskedEmail?: string };
        }) => {
          if (!alive) return;
          if (json.ok && json.data?.active && !json.data.emailVerified) {
            setNeedsPendingEmail(true);
            if (json.data.maskedEmail) setMaskedEmail(json.data.maskedEmail);
          }
          setPreviewChecked(true);
        },
      )
      .catch(() => {
        if (alive) setPreviewChecked(true);
      });

    return () => {
      alive = false;
    };
  }, []);

  async function handleConfirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    if (!token.trim()) {
      setError("请从最新邮件打开或粘贴验证码");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ token: token.trim() }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { next: "complete_signup" | "waitlist"; redirect?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        setError(json.error?.message ?? "验证链接无效或已过期");
        return;
      }
      if (json.data.next === "waitlist") {
        setDone("候补邮箱已确认，你的申请已进入审核队列。");
        return;
      }
      router.push(json.data.redirect ?? "/complete-signup");
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  async function handleSendPendingEmail(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/pending/email", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ email: pendingEmail.trim() }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { message?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "发送验证邮件失败，请检查邮箱格式");
        return;
      }
      setPendingEmailSent(
        json.data?.message ?? "若该地址可用，我们会发送验证邮件，请查收收件箱。",
      );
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
        <Link href="/" className="inline-block text-sm text-[var(--color-accent)] hover:underline">
          返回首页
        </Link>
      </div>
    );
  }

  if (needsPendingEmail && !token) {
    return (
      <div className="space-y-4">
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text)]">
          你的第三方账号尚未完成站内邮箱确认，请填写并验证一个可用邮箱以继续注册。
          {maskedEmail && !maskedEmail.includes("pending") && (
            <>
              <br />
              当前提示：{maskedEmail}
            </>
          )}
        </div>

        {pendingEmailSent ? (
          <div
            role="status"
            aria-live="polite"
            className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3 text-sm text-[var(--color-text)]"
          >
            {pendingEmailSent}
          </div>
        ) : (
          <form onSubmit={handleSendPendingEmail} className="space-y-4">
            <Field id="pending-email-input" label="补充邮箱" required hint="仅用于验证身份与接收安全通知">
              {(p) => (
                <Input
                  {...p}
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={pendingEmail}
                  onChange={(e) => setPendingEmail(e.target.value)}
                  placeholder="you@example.com"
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
              补充邮箱并发送验证邮件
            </Button>
          </form>
        )}

        <div className="border-t border-[var(--color-border)] pt-3">
          <button
            type="button"
            onClick={() => setNeedsPendingEmail(false)}
            className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline"
          >
            已收到验证码？点击手工粘贴
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleConfirm} className="space-y-4">
      {previewChecked && previewValid && maskedEmail && (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text)]">
          用途：{kind === "waitlist_verify" ? "确认候补邮箱" : "确认注册邮箱"}
          <br />
          目标邮箱：{maskedEmail}
        </div>
      )}

      <Field
        id="verify-token"
        label="验证令牌"
        required
        hint="请从最新邮件打开链接，或手工粘贴链接尾部的验证码"
      >
        {(p) => (
          <Input
            {...p}
            name="token"
            type="text"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="粘贴验证令牌"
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
        确认验证
      </Button>

      <div className="flex items-center justify-between text-sm text-[var(--color-text-muted)]">
        <Link href="/register" className="hover:text-[var(--color-text)] hover:underline">
          重新发送验证邮件
        </Link>
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          返回登录
        </Link>
      </div>

      <noscript>
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
          请将邮件链接中 #token= 之后的验证码手工粘贴到上方输入框，并启用脚本完成确认。
        </p>
      </noscript>
    </form>
  );
}
