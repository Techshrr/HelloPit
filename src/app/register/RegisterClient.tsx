"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { GoogleOneTap, TurnstileWidget } from "@/ui/auth";
import { Button, Field, Input } from "@/ui/primitives";

export function RegisterClient({
  initialMode = "open",
  initialInvite = "",
  oneTapEnabled = false,
  googleClientId = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  initialMode?: "open" | "hybrid" | "invite_only" | "closed";
  initialInvite?: string;
  oneTapEnabled?: boolean;
  googleClientId?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [mode, setMode] = useState<"open" | "hybrid" | "invite_only" | "closed">(initialMode);
  const [methods, setMethods] = useState<string[]>(["password"]);
  const [email, setEmail] = useState("");
  const [invite, setInvite] = useState(initialInvite);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [showInvite, setShowInvite] = useState(
    Boolean(initialInvite) || initialMode === "invite_only" || initialMode === "hybrid",
  );
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<"google" | "github" | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          data?: {
            csrf: string;
            methods?: string[];
            registrationMode: "open" | "hybrid" | "invite_only" | "closed";
          };
        }) => {
          if (!alive || !json.ok || !json.data) return;
          setCsrf(json.data.csrf);
          setMode(json.data.registrationMode);
          if (Array.isArray(json.data.methods)) {
            setMethods(json.data.methods);
          }
          if (
            json.data.registrationMode === "invite_only" ||
            json.data.registrationMode === "hybrid"
          ) {
            setShowInvite(true);
          }
        },
      )
      .catch(() => {
        if (alive) setError("无法初始化安全上下文，请刷新页面重试");
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          email: email.trim(),
          ...(invite.trim() ? { invite: invite.trim() } : {}),
          ...(turnstileToken ? { turnstile: turnstileToken } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { message: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        setError(json.error?.message ?? "提交失败，请检查邮箱格式后重试");
        return;
      }
      setDoneMessage(json.data?.message ?? "若该地址可用，我们会发送验证邮件，请查收收件箱。");
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  async function handleOauth(provider: "google" | "github") {
    if (oauthLoading) return;
    setError(null);
    setOauthLoading(provider);
    try {
      const res = await fetch(`/api/auth/oauth/${provider}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ intent: "login", returnTo: "/" }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { url?: string };
      };
      if (!res.ok || !json.ok || !json.data?.url) {
        setError("未完成授权，你仍可使用邮箱注册");
        return;
      }
      window.location.href = json.data.url;
    } catch {
      setError("未完成授权，你仍可使用邮箱注册");
    } finally {
      setOauthLoading(null);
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
        <p className="text-sm text-[var(--color-text-muted)]">
          验证链接 24 小时内有效。你也可以打开{" "}
          <Link href="/verify-email" className="text-[var(--color-accent)] hover:underline">
            邮箱验证页
          </Link>{" "}
          手工粘贴验证码。
        </p>
        <div className="flex justify-between text-sm">
          <button
            type="button"
            onClick={() => setDoneMessage(null)}
            className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline"
          >
            更换邮箱重试
          </button>
          <Link href="/login" className="text-[var(--color-accent)] hover:underline">
            前往登录
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <GoogleOneTap
        enabled={oneTapEnabled && Boolean(googleClientId) && mode !== "closed"}
        clientId={googleClientId}
        csrfToken={csrf}
        isAuthenticated={false}
        onRedirect={(target) => {
          router.push(target);
          router.refresh();
        }}
        onError={(msg) => setError(msg)}
      />

      {mode === "closed" && (
        <div className="rounded-md border border-[var(--color-warning-line)] bg-[var(--color-warning-soft)] px-3 py-2 text-sm text-[var(--color-text)]">
          当前站点已暂停新用户注册，已有账号仍可正常登录。
        </div>
      )}

      {mode === "hybrid" && (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text-muted)]">
          当前为混合准入模式：可使用邀请码注册，符合条件时也可使用 GitHub 老号豁免或申请候补。
        </div>
      )}

      <form onSubmit={handleSubmit} method="post" action="/api/auth/register" className="space-y-4">
        <input type="hidden" name="csrf" value={csrf} />

        <Field id="register-email" label="邮箱" required hint="仅用于验证身份与接收必要安全通知">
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

        {showInvite ? (
          <Field
            id="register-invite"
            label={mode === "invite_only" ? "邀请码" : "邀请码（可选）"}
            required={mode === "invite_only"}
          >
            {(p) => (
              <Input
                {...p}
                name="invite"
                type="text"
                autoComplete="off"
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                placeholder="输入邀请码"
              />
            )}
          </Field>
        ) : (
          <button
            type="button"
            onClick={() => setShowInvite(true)}
            className="text-sm text-[var(--color-accent)] hover:underline"
          >
            我有邀请码
          </button>
        )}

        <p className="text-xs leading-relaxed text-[var(--color-text-muted)]">
          提交即表示你已了解我们会为创建账号与保障安全处理你的邮箱地址。请阅读{" "}
          <Link href="/legal/terms" className="underline">
            服务条款
          </Link>{" "}
          与{" "}
          <Link href="/legal/privacy" className="underline">
            隐私政策
          </Link>
          。
        </p>

        <TurnstileWidget
          enabled={turnstileEnabled}
          siteKey={turnstileSiteKey}
          action="register"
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

        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={loading}
          disabled={mode === "closed"}
        >
          发送验证邮件
        </Button>
      </form>

      {mode !== "closed" && (methods.includes("google") || methods.includes("github")) && (
        <div className="space-y-2 border-t border-[var(--color-border)] pt-4">
          {methods.includes("google") && (
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              loading={oauthLoading === "google"}
              onClick={() => handleOauth("google")}
            >
              使用 Google 继续
            </Button>
          )}
          {methods.includes("github") && (
            <Button
              type="button"
              variant="secondary"
              className="w-full"
              loading={oauthLoading === "github"}
              onClick={() => handleOauth("github")}
            >
              使用 GitHub 继续
            </Button>
          )}
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-[var(--color-text-muted)]">
        <Link href="/login" className="hover:text-[var(--color-text)] hover:underline">
          已有账号，去登录
        </Link>
        {mode !== "open" && (
          <Link href="/waitlist" className="hover:text-[var(--color-text)] hover:underline">
            申请候补
          </Link>
        )}
      </div>

      <noscript>
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
          请启用脚本后完成安全校验并提交注册请求。
        </p>
      </noscript>
    </div>
  );
}
