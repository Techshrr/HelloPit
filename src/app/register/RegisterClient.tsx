"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { GoogleOneTap, OAuthButtons, TurnstileWidget } from "@/ui/auth";
import { clearCsrfCache } from "@/ui/forum/api-client";
import { Button, buttonClasses, Field, Input } from "@/ui/primitives";

export function RegisterClient({
  initialMode = "closed",
  initialAvailable = false,
  initialUnavailableReason = null,
  initialUnavailableMessage = null,
  initialInvite = "",
  oneTapEnabled = false,
  googleClientId = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  initialMode?: "open" | "hybrid" | "invite_only" | "closed";
  initialAvailable?: boolean;
  initialUnavailableReason?: string | null;
  initialUnavailableMessage?: string | null;
  initialInvite?: string;
  oneTapEnabled?: boolean;
  googleClientId?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [mode, setMode] = useState<"open" | "hybrid" | "invite_only" | "closed">(initialMode);
  const [available, setAvailable] = useState(initialAvailable);
  const [unavailableMessage, setUnavailableMessage] = useState<string | null>(
    initialUnavailableMessage,
  );
  const [unavailableReason, setUnavailableReason] = useState<string | null>(
    initialUnavailableReason,
  );
  const [methods, setMethods] = useState<string[]>(["password"]);
  const [email, setEmail] = useState("");
  const [invite, setInvite] = useState(initialInvite);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [showInvite, setShowInvite] = useState(
    Boolean(initialInvite) || initialMode === "invite_only" || initialMode === "hybrid",
  );
  const [loading, setLoading] = useState(false);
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
            registrationAvailable?: boolean;
            registrationUnavailableReason?: string | null;
            registrationUnavailableMessage?: string | null;
          };
        }) => {
          if (!alive || !json.ok || !json.data) return;
          setCsrf(json.data.csrf);
          const nextAvailable =
            typeof json.data.registrationAvailable === "boolean"
              ? json.data.registrationAvailable
              : json.data.registrationMode !== "closed";
          setAvailable(nextAvailable);
          setMode(nextAvailable ? json.data.registrationMode : "closed");
          setUnavailableReason(json.data.registrationUnavailableReason ?? null);
          setUnavailableMessage(
            nextAvailable
              ? null
              : (json.data.registrationUnavailableMessage ??
                "当前站点暂未开放新用户注册，已有账号仍可正常登录。"),
          );
          if (Array.isArray(json.data.methods)) {
            setMethods(json.data.methods);
          }
          if (
            nextAvailable &&
            (json.data.registrationMode === "invite_only" ||
              json.data.registrationMode === "hybrid")
          ) {
            setShowInvite(true);
          }
        },
      )
      .catch(() => {
        if (alive) {
          setAvailable(false);
          setMode("closed");
          setError("无法初始化安全上下文，请刷新页面重试");
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !available || mode === "closed") return;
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

  if (doneMessage) {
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
          <span>{doneMessage}</span>
        </div>
        <p className="m-0 text-[13px] leading-5 text-[var(--muted)]">
          验证链接 24 小时内有效。你也可以打开{" "}
          <Link href="/verify-email" className="text-[var(--link)] hover:underline">
            邮箱验证页
          </Link>{" "}
          手动粘贴验证码。
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px]">
          <button
            type="button"
            onClick={() => setDoneMessage(null)}
            className="cursor-pointer text-[var(--muted)] hover:text-[var(--text)] hover:underline"
          >
            更换邮箱重试
          </button>
          <Link href="/login" className="font-medium text-[var(--link)] no-underline hover:underline">
            前往登录
          </Link>
        </div>
      </div>
    );
  }

  const registrationBlocked = !available || mode === "closed";

  // 不可用时仅渲染一段清晰中文说明 + 可执行下一步，避免重复解释与整套灰化禁用表单
  if (registrationBlocked) {
    return (
      <div className="flex flex-col gap-4">
        <div
          role="status"
          data-unavailable-reason={unavailableReason ?? "registration_closed"}
          className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-3 text-[13px] leading-6 text-[var(--warn-text)]"
        >
          {unavailableMessage ?? "当前站点暂未开放新用户注册，已有账号仍可正常登录。"}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/login"
            className={buttonClasses({
              variant: "primary",
              size: "md",
              className: "flex-1 justify-center",
            })}
          >
            返回登录
          </Link>
          <Link
            href="/"
            className={buttonClasses({
              variant: "secondary",
              size: "md",
              className: "flex-1 justify-center",
            })}
          >
            返回首页
          </Link>
        </div>
      </div>
    );
  }

  const googleEnabled = methods.includes("google");
  const githubEnabled = methods.includes("github");
  const hasOAuth = googleEnabled || githubEnabled;

  return (
    <div className="space-y-5">
      <GoogleOneTap
        enabled={oneTapEnabled && Boolean(googleClientId)}
        clientId={googleClientId}
        csrfToken={csrf}
        isAuthenticated={false}
        onRedirect={(target) => {
          clearCsrfCache();
          router.push(target);
          router.refresh();
        }}
        onError={(msg) => setError(msg)}
      />

      {mode === "hybrid" && (
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2.5 text-[13px] leading-5 text-[var(--muted)]">
          当前为混合准入模式：可使用邀请码注册，符合条件时也可使用 GitHub 老号豁免或申请候补。
        </div>
      )}

      {hasOAuth && (
        <div className="space-y-2.5">
          <OAuthButtons
            googleEnabled={googleEnabled}
            githubEnabled={githubEnabled}
            intent="login"
            returnTo="/"
            mode="register"
            csrfToken={csrf}
            onError={(msg) => setError(msg)}
          />
          <div className="relative flex items-center py-1" aria-hidden="true">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="px-3 text-[12px] text-[var(--muted)]">或使用邮箱注册</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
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
            className="cursor-pointer text-[13px] font-medium text-[var(--link)] hover:underline"
          >
            我有邀请码
          </button>
        )}

        <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
          提交即表示你已了解我们会为创建账号与保障安全处理你的邮箱地址。请阅读{" "}
          <Link href="/legal/terms" className="text-[var(--text)] underline">
            服务条款
          </Link>{" "}
          与{" "}
          <Link href="/legal/privacy" className="text-[var(--text)] underline">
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
        >
          发送验证邮件
        </Button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px] text-[var(--muted)]">
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          已有账号，去登录
        </Link>
        {mode !== "open" && (
          <Link href="/waitlist" className="font-medium text-[var(--link)] no-underline hover:underline">
            申请候补
          </Link>
        )}
      </div>

      <noscript>
        <p className="m-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
          请启用脚本后完成安全校验并提交注册请求。
        </p>
      </noscript>
    </div>
  );
}
