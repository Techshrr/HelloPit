"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GoogleOneTap, OAuthButtons, TurnstileWidget } from "@/ui/auth";
import { clearCsrfCache } from "@/ui/forum/api-client";
import { Button, Field, Input } from "@/ui/primitives";

interface ContextResponse {
  ok: boolean;
  data?: {
    csrf: string;
    methods: string[];
    registrationMode: "open" | "hybrid" | "invite_only" | "closed";
    registrationAvailable?: boolean;
  };
}

const DISALLOWED_RETURN_PREFIXES = ["/jump", "/api/", "/auth/logout"];

/**
 * 客户端安全 returnTo 校验（与服务端 sanitizeReturnTo 保持一致，避免开放跳转）。
 * 完整支持 /new?category=share、/check-in、/search?q=...、/t/123#floor-5 等本站相对路径。
 */
function normalizeClientReturnTo(candidate: string | undefined): string {
  if (!candidate) return "/";
  const raw = candidate.trim();
  if (!raw || raw.length > 512) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  const lowered = raw.toLowerCase();
  if (lowered.includes("%5c") || lowered.startsWith("/%2f")) return "/";
  try {
    const sentinel = "https://openforum.invalid";
    const parsed = new URL(raw, sentinel);
    if (parsed.origin !== sentinel) return "/";
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return "/";
    if (
      DISALLOWED_RETURN_PREFIXES.some((prefix) =>
        prefix.endsWith("/")
          ? parsed.pathname.startsWith(prefix)
          : parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`),
      )
    ) {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

function appendReturnTo(path: string, safeReturnTo: string): string {
  if (safeReturnTo === "/") return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}returnTo=${encodeURIComponent(safeReturnTo)}`;
}

export function LoginClient({
  returnTo = "/",
  initialGoogleEnabled = false,
  initialGithubEnabled = false,
  initialRegistrationAvailable = false,
  oneTapEnabled = false,
  googleClientId = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  returnTo?: string;
  initialGoogleEnabled?: boolean;
  initialGithubEnabled?: boolean;
  /** 注册入口初始可见性（缺省 fail-closed 为 false，待 /api/auth/context 确认后再展示） */
  initialRegistrationAvailable?: boolean;
  oneTapEnabled?: boolean;
  googleClientId?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const safeReturnTo = normalizeClientReturnTo(returnTo);
  const [csrf, setCsrf] = useState("");
  const [registrationAvailable, setRegistrationAvailable] = useState(
    initialRegistrationAvailable,
  );
  const [methods, setMethods] = useState<string[]>(() => {
    const initial = ["password"];
    if (initialGoogleEnabled) initial.push("google");
    if (initialGithubEnabled) initial.push("github");
    return initial;
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oneTapStatus, setOneTapStatus] = useState<
    "idle" | "loading" | "ready" | "dismissed" | "unavailable"
  >("idle");
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json() as Promise<ContextResponse>)
      .then((json) => {
        if (!alive || !json.ok || !json.data) return;
        setCsrf(json.data.csrf);
        setMethods(json.data.methods);
        const canRegister =
          typeof json.data.registrationAvailable === "boolean"
            ? json.data.registrationAvailable
            : json.data.registrationMode !== "closed";
        setRegistrationAvailable(canRegister);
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
          returnTo: safeReturnTo,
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
      clearCsrfCache();
      // 严禁绕过二步挑战、邮箱验证或完善注册等必经步骤
      if (json.data.next === "mfa" && json.data.challengeId) {
        sessionStorage.setItem("of_mfa_challenge", json.data.challengeId);
        router.push(appendReturnTo("/auth/challenge", safeReturnTo));
        return;
      }
      if (json.data.next === "verify_email") {
        const target = json.data.redirect
          ? normalizeClientReturnTo(json.data.redirect)
          : appendReturnTo("/verify-email", safeReturnTo);
        router.push(target);
        return;
      }
      if (json.data.next === "complete_signup") {
        const target = json.data.redirect
          ? normalizeClientReturnTo(json.data.redirect)
          : appendReturnTo("/complete-signup", safeReturnTo);
        router.push(target);
        return;
      }
      if (json.data.next === "link") {
        const target = json.data.redirect
          ? normalizeClientReturnTo(json.data.redirect)
          : "/auth/link";
        router.push(target);
        return;
      }
      router.push(normalizeClientReturnTo(json.data.redirect ?? safeReturnTo));
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  const googleEnabled = methods.includes("google");
  const githubEnabled = methods.includes("github");
  const hasOAuth = googleEnabled || githubEnabled;

  return (
    <div className="space-y-5">
      {googleEnabled ? (
        <GoogleOneTap
          enabled={oneTapEnabled && Boolean(googleClientId)}
          clientId={googleClientId}
          csrfToken={csrf}
          isAuthenticated={false}
          returnTo={safeReturnTo}
          onRedirect={(target) => {
            clearCsrfCache();
            router.push(normalizeClientReturnTo(target));
            router.refresh();
          }}
          onError={(msg) => setError(msg)}
          onStatusChange={(status) => setOneTapStatus(status)}
        />
      ) : null}

      {hasOAuth && (
        <div className="space-y-2.5">
          <OAuthButtons
            googleEnabled={googleEnabled}
            githubEnabled={githubEnabled}
            intent="login"
            returnTo={safeReturnTo}
            mode="login"
            csrfToken={csrf}
            onError={(msg) => setError(msg)}
          />
          {googleEnabled && oneTapEnabled && oneTapStatus === "dismissed" ? (
            <p className="m-0 text-center text-[12px] text-[var(--muted)]">
              已关闭快捷登录提示，可点击上方按钮或使用邮箱继续。
            </p>
          ) : null}
          <div className="relative flex items-center py-1" aria-hidden="true">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="px-3 text-[12px] text-[var(--muted)]">或使用邮箱登录</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} method="post" action="/api/auth/login" className="space-y-4">
        <input type="hidden" name="csrf" value={csrf} />
        <input type="hidden" name="returnTo" value={safeReturnTo} />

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
                className="absolute inset-y-0 right-1.5 my-1 flex items-center rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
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
            className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] leading-5 text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          loading={loading}
          disabled={!csrf && !error}
        >
          登录
        </Button>
      </form>

      <div
        className={
          registrationAvailable
            ? "flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]"
            : "flex flex-wrap items-center justify-center border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]"
        }
      >
        <Link href="/forgot-password" className="no-underline hover:text-[var(--text)] hover:underline">
          忘记密码
        </Link>
        {registrationAvailable ? (
          <Link href="/register" className="font-medium text-[var(--link)] no-underline hover:underline">
            注册新账号
          </Link>
        ) : null}
      </div>

      <noscript>
        <p className="m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
          当前浏览器未启用脚本。建议开启脚本后获取安全 CSRF 令牌再提交登录。
        </p>
      </noscript>
    </div>
  );
}
