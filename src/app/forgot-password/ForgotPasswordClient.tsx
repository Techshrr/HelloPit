"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { TurnstileWidget } from "@/ui/auth";
import { Button, buttonClasses, Field, Input } from "@/ui/primitives";

export function ForgotPasswordClient({
  initialMailAvailable = false,
  initialUnavailableMessage = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  initialMailAvailable?: boolean;
  initialUnavailableMessage?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const [csrf, setCsrf] = useState("");
  const [mailAvailable, setMailAvailable] = useState(initialMailAvailable);
  const [unavailableMessage, setUnavailableMessage] = useState<string | null>(
    initialUnavailableMessage,
  );
  const [email, setEmail] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          data?: {
            csrf: string;
            passwordResetAvailable?: boolean;
            passwordResetUnavailableMessage?: string | null;
          };
        }) => {
          if (!json.ok || !json.data) return;
          if (json.data.csrf) setCsrf(json.data.csrf);
          if (typeof json.data.passwordResetAvailable === "boolean") {
            setMailAvailable(json.data.passwordResetAvailable);
            setUnavailableMessage(
              json.data.passwordResetAvailable
                ? null
                : (json.data.passwordResetUnavailableMessage ??
                  "当前环境暂未启用外部邮件投递服务，请联系站点管理员协助重置密码。"),
            );
          }
        },
      )
      .catch(() => {});
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !mailAvailable) return;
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
          className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--text)]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>{doneMessage}</span>
        </div>
        <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
          重置链接 30 分钟内有效。若账号仅绑定第三方登录，我们会提示对应的登录方式。
        </p>
        <div className="border-t border-[var(--border)] pt-4 text-center text-[13px]">
          <Link href="/login" className="font-medium text-[var(--link)] no-underline hover:underline">
            返回登录
          </Link>
        </div>
      </div>
    );
  }

  // 邮件投递不可用时仅渲染一段清晰中文说明 + 可执行下一步，不渲染整套灰化禁用表单
  if (!mailAvailable) {
    return (
      <div className="flex flex-col gap-4">
        <div
          role="status"
          className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-3 text-[13px] leading-6 text-[var(--warn-text)]"
        >
          {unavailableMessage ??
            "当前环境暂未启用外部邮件投递服务，请联系站点管理员协助重置密码。"}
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

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field
        id="forgot-email"
        label="注册邮箱"
        required
        hint="为了保护账号隐私，我们不会透露邮箱是否已注册"
      >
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
        发送重置邮件
      </Button>

      <div className="border-t border-[var(--border)] pt-4 text-center text-[13px] text-[var(--muted)]">
        <Link href="/login" className="no-underline hover:text-[var(--text)] hover:underline">
          返回登录
        </Link>
      </div>
    </form>
  );
}
