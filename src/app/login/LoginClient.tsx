"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GoogleOneTap, TurnstileWidget } from "@/ui/auth";
import { Button, Field, Input } from "@/ui/primitives";

interface ContextResponse {
  ok: boolean;
  data?: {
    csrf: string;
    methods: string[];
    registrationMode: "open" | "hybrid" | "invite_only" | "closed";
  };
}

export function LoginClient({
  returnTo = "/",
  oneTapEnabled = false,
  googleClientId = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  returnTo?: string;
  oneTapEnabled?: boolean;
  googleClientId?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [methods, setMethods] = useState<string[]>(["password"]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthLoading, setOauthLoading] = useState<"google" | "github" | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json() as Promise<ContextResponse>)
      .then((json) => {
        if (!alive || !json.ok || !json.data) return;
        setCsrf(json.data.csrf);
        setMethods(json.data.methods);
      })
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
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          email: email.trim(),
          password,
          returnTo,
          ...(turnstileToken ? { turnstile: turnstileToken } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { next: string; challengeId?: string; redirect?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        setError(json.error?.message ?? "邮箱或密码不正确");
        emailRef.current?.focus();
        return;
      }
      if (json.data.next === "mfa" && json.data.challengeId) {
        sessionStorage.setItem("of_mfa_challenge", json.data.challengeId);
        router.push("/auth/challenge");
        return;
      }
      router.push(json.data.redirect ?? returnTo);
      router.refresh();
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
        body: JSON.stringify({ intent: "login", returnTo }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { url?: string };
      };
      if (!res.ok || !json.ok || !json.data?.url) {
        setError("未完成授权，你仍可使用邮箱登录");
        return;
      }
      window.location.href = json.data.url;
    } catch {
      setError("未完成授权，你仍可使用邮箱登录");
    } finally {
      setOauthLoading(null);
    }
  }

  return (
    <div className="space-y-5">
      <GoogleOneTap
        enabled={oneTapEnabled && Boolean(googleClientId)}
        clientId={googleClientId}
        csrfToken={csrf}
        isAuthenticated={false}
        onRedirect={(target) => {
          router.push(target);
          router.refresh();
        }}
        onError={(msg) => setError(msg)}
      />

      <form onSubmit={handleSubmit} method="post" action="/api/auth/login" className="space-y-4">
        <input type="hidden" name="csrf" value={csrf} />
        <input type="hidden" name="returnTo" value={returnTo} />

        <Field id="login-email" label="邮箱" required>
          {(p) => (
            <Input
              {...p}
              ref={emailRef}
              name="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          )}
        </Field>

        <Field id="login-password" label="密码" required>
          {(p) => (
            <div className="relative">
              <Input
                {...p}
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pr-16"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-2 flex items-center px-2 text-xs text-[var(--muted)] hover:text-[var(--text)]"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
              >
                {showPassword ? "隐藏" : "显示"}
              </button>
            </div>
          )}
        </Field>

        <TurnstileWidget
          enabled={turnstileEnabled}
          siteKey={turnstileSiteKey}
          action="login"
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
          disabled={!csrf && !error}
        >
          登录
        </Button>
      </form>

      {(methods.includes("google") || methods.includes("github")) && (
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
        <Link href="/forgot-password" className="hover:text-[var(--color-text)] hover:underline">
          忘记密码
        </Link>
        <Link href="/register" className="hover:text-[var(--color-text)] hover:underline">
          注册新账号
        </Link>
      </div>

      <noscript>
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
          当前浏览器未启用脚本。建议开启脚本后获取安全 CSRF 令牌再提交登录。
        </p>
      </noscript>
    </div>
  );
}
