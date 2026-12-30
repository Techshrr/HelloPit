"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export interface OAuthButtonsProps {
  googleEnabled?: boolean;
  githubEnabled?: boolean;
  intent?: "login" | "link" | "reauth";
  returnTo?: string;
  mode?: "login" | "register" | "security";
  csrfToken?: string;
  /** 当父组件在无第三方可用且希望提示回退说明时启用 */
  showUnavailableFallback?: boolean;
  onError?: (message: string) => void;
  className?: string;
}

function GoogleMark() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 0.297C5.37 0.297 0 5.67 0 12.297c0 5.302 3.438 9.8 8.205 11.387.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297 24 5.67 18.627 0.297 12 0.297z" />
    </svg>
  );
}

/**
 * Google / GitHub 官方规范样式授权按钮组（docs/03-auth.md）。
 * 每个按钮拥有独立 loading 状态与超时解除禁用逻辑，整页跳转不弹出第三方窗口。
 */
export function OAuthButtons({
  googleEnabled = false,
  githubEnabled = false,
  intent = "login",
  returnTo = "/",
  mode = "login",
  csrfToken,
  showUnavailableFallback = false,
  onError,
  className,
}: OAuthButtonsProps) {
  const [loadingProvider, setLoadingProvider] = React.useState<"google" | "github" | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  if (!googleEnabled && !githubEnabled) {
    // 登录页在第三方登录全关时不展示多余第三方提示，仅在安全设置等显式场景按需显示
    if (!showUnavailableFallback || mode === "login") return null;
    return (
      <p
        className={cn(
          "m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]",
          className,
        )}
      >
        当前未启用第三方账号绑定。
      </p>
    );
  }

  async function startProvider(provider: "google" | "github") {
    if (loadingProvider !== null) return;
    setLocalError(null);
    setLoadingProvider(provider);

    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      setLoadingProvider(null);
      const msg = "授权跳转超时，请重试或改用邮箱方式";
      setLocalError(msg);
      onError?.(msg);
    }, 15_000);

    try {
      let activeCsrf = csrfToken?.trim() ?? "";
      if (!activeCsrf) {
        const ctxRes = await fetch("/api/auth/context", {
          credentials: "same-origin",
          cache: "no-store",
        });
        const ctxJson = (await ctxRes.json()) as {
          ok?: boolean;
          data?: { csrf?: string };
        };
        if (ctxRes.ok && ctxJson.ok && ctxJson.data?.csrf) {
          activeCsrf = ctxJson.data.csrf;
        }
      }

      const res = await fetch(`/api/auth/oauth/${provider}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(activeCsrf ? { "X-CSRF-Token": activeCsrf } : {}),
        },
        body: JSON.stringify({ intent, returnTo }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { url?: string };
        error?: { code?: string; message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.url) {
        const fallbackMsg =
          json.error?.code === "CANCELLED"
            ? "已取消第三方授权，你仍可使用邮箱方式继续"
            : json.error?.message || "未完成授权，你仍可使用邮箱方式继续";
        throw new Error(fallbackMsg);
      }
      window.location.assign(json.data.url);
    } catch (err) {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      setLoadingProvider(null);
      const message =
        err instanceof Error ? err.message : "未完成授权，你仍可使用邮箱方式继续";
      setLocalError(message);
      onError?.(message);
    }
  }

  const googleLabel =
    mode === "security"
      ? intent === "reauth"
        ? "使用 Google 重新验证"
        : "绑定 Google 账号"
      : "使用 Google 继续";
  const githubLabel =
    mode === "security"
      ? intent === "reauth"
        ? "使用 GitHub 重新验证"
        : "绑定 GitHub 账号"
      : "使用 GitHub 继续";

  return (
    <div className={cn("flex flex-col gap-2.5", className)}>
      {googleEnabled ? (
        <button
          type="button"
          onClick={() => void startProvider("google")}
          disabled={loadingProvider !== null}
          aria-busy={loadingProvider === "google" || undefined}
          className={cn(
            "of-press inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-[var(--radius-control)]",
            "border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] font-medium text-[var(--text)]",
            "cursor-pointer of-hover-surface disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          {loadingProvider === "google" ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <GoogleMark />
          )}
          <span className="truncate">
            {loadingProvider === "google" ? "正在跳转 Google…" : googleLabel}
          </span>
        </button>
      ) : null}

      {githubEnabled ? (
        <button
          type="button"
          onClick={() => void startProvider("github")}
          disabled={loadingProvider !== null}
          aria-busy={loadingProvider === "github" || undefined}
          className={cn(
            "of-press inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-[var(--radius-control)]",
            "border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] font-medium text-[var(--text)]",
            "cursor-pointer of-hover-surface disabled:cursor-not-allowed disabled:opacity-60",
          )}
        >
          {loadingProvider === "github" ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <GitHubMark />
          )}
          <span className="truncate">
            {loadingProvider === "github" ? "正在跳转 GitHub…" : githubLabel}
          </span>
        </button>
      ) : null}

      {localError ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          {localError}
        </p>
      ) : null}
    </div>
  );
}
