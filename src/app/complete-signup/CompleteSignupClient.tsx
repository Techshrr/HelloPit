"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2, Eye, EyeOff } from "lucide-react";
import { TurnstileWidget } from "@/ui/auth";
import { Button, Field, Input } from "@/ui/primitives";

interface LegalDocSummary {
  id: string;
  slug: string;
  locale: string;
  revision: number;
}

interface SignupContext {
  active: boolean;
  maskedEmail?: string;
  isOauth?: boolean;
  registrationMode: "open" | "hybrid" | "invite_only" | "closed";
  registrationEnabled: boolean;
  registrationAvailable?: boolean;
  registrationUnavailableReason?: string | null;
  registrationUnavailableMessage?: string | null;
  policyRevision: number;
  mandatoryLegalDocs: LegalDocSummary[];
  hasInviteHint?: boolean;
  inviteBypassed?: boolean;
}

export function CompleteSignupClient({
  initialAvailable = false,
  initialUnavailableMessage = null,
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  initialAvailable?: boolean;
  initialUnavailableMessage?: string | null;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [ctx, setCtx] = useState<SignupContext | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [invite, setInvite] = useState("");
  const [accept, setAccept] = useState(false);
  const [privacyRead, setPrivacyRead] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refreshContexts() {
    const [authRes, signupRes] = await Promise.all([
      fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/auth/complete-signup", { credentials: "same-origin", cache: "no-store" }),
    ]);
    const authJson = (await authRes.json()) as { ok: boolean; data?: { csrf: string } };
    const signupJson = (await signupRes.json()) as { ok: boolean; data?: SignupContext };
    if (authJson.ok && authJson.data?.csrf) setCsrf(authJson.data.csrf);
    if (signupJson.ok && signupJson.data) setCtx(signupJson.data);
  }

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" }).then((r) => r.json()),
      fetch("/api/auth/complete-signup", { credentials: "same-origin", cache: "no-store" }).then((r) => r.json()),
    ])
      .then(([authJson, signupJson]: [{ ok: boolean; data?: { csrf: string } }, { ok: boolean; data?: SignupContext }]) => {
        if (!alive) return;
        if (authJson.ok && authJson.data?.csrf) setCsrf(authJson.data.csrf);
        if (signupJson.ok && signupJson.data) setCtx(signupJson.data);
      })
      .catch(() => {
        if (alive) setError("无法读取注册状态，请刷新页面重试");
      });
    return () => {
      alive = false;
    };
  }, []);

  const registrationAvailable = ctx
    ? (ctx.registrationAvailable ?? (ctx.registrationEnabled && ctx.registrationMode !== "closed"))
    : initialAvailable;
  const unavailableMessage =
    ctx?.registrationUnavailableMessage ??
    initialUnavailableMessage ??
    "当前站点暂未开放新用户注册，已有账号仍可正常登录。";

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !ctx || !registrationAvailable) return;
    setError(null);
    setLoading(true);
    try {
      const policyIds = ctx.mandatoryLegalDocs.map((d) => d.id);
      const res = await fetch("/api/auth/complete-signup", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          username: username.trim(),
          ...(password ? { password } : {}),
          ...(invite.trim() ? { invite: invite.trim() } : {}),
          policyIds,
          policyRevision: ctx.policyRevision,
          accept,
          privacyRead,
          ...(turnstileToken ? { turnstile: turnstileToken } : {}),
        }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        data?: { redirect?: string };
        error?: { code?: string; message?: string };
      };
      if (!res.ok || !json.ok) {
        if (json.error?.code === "POLICY_CHANGED") {
          await refreshContexts();
        }
        setError(json.error?.message ?? "注册未完成，请核对输入后重试");
        return;
      }
      router.push(json.data?.redirect ?? "/");
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  if (!registrationAvailable) {
    return (
      <div className="space-y-4">
        <div
          role="status"
          className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-3 text-[13px] leading-5 text-[var(--warn-text)]"
        >
          {unavailableMessage}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-4 text-[13px]">
          <Link href="/" className="text-[var(--muted)] no-underline hover:text-[var(--text)] hover:underline">
            返回首页
          </Link>
          <Link href="/login" className="font-medium text-[var(--link)] no-underline hover:underline">
            已有账号去登录
          </Link>
        </div>
      </div>
    );
  }

  if (ctx && !ctx.active) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2.5 text-[13px] leading-5 text-[var(--danger)]"
        >
          待注册会话已过期或不存在，请重新验证邮箱或第三方账号。
        </div>
        <div className="border-t border-[var(--border)] pt-4 text-center text-[13px]">
          <Link href="/register" className="font-medium text-[var(--link)] no-underline hover:underline">
            重新注册
          </Link>
        </div>
      </div>
    );
  }

  const needsInvite =
    !ctx?.inviteBypassed &&
    (ctx?.registrationMode === "invite_only" || ctx?.registrationMode === "hybrid");

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {ctx?.maskedEmail && (
        <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-3 py-2.5 text-[13px] text-[var(--text)]">
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-[var(--good)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            已验证邮箱：<strong className="font-semibold tabular-nums">{ctx.maskedEmail}</strong>
          </span>
        </div>
      )}

      {ctx?.inviteBypassed && (
        <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] leading-5 text-[var(--muted)]">
          已通过 GitHub 老号豁免核验，无需填写邀请码。
        </div>
      )}

      <Field
        id="signup-username"
        label="用户名"
        required
        hint="以英文字母开头，3–24 位字母、数字或下划线，创建后锁定"
      >
        {(p) => (
          <Input
            {...p}
            name="username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="例如 alice_01"
          />
        )}
      </Field>

      {!ctx?.isOauth && (
        <Field
          id="signup-password"
          label="登录密码"
          required
          hint="至少 15 个字符，支持空格与粘贴，不使用弱口令"
        >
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
                className="absolute inset-y-0 right-1.5 my-1 inline-flex items-center gap-1 rounded-[var(--radius-control)] px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--soft)] hover:text-[var(--text)]"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
              >
                {showPassword ? (
                  <EyeOff className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                )}
                <span>{showPassword ? "隐藏" : "显示"}</span>
              </button>
            </div>
          )}
        </Field>
      )}

      {(needsInvite || ctx?.registrationMode === "open") && (
        <Field
          id="signup-invite"
          label={needsInvite && !ctx?.hasInviteHint ? "邀请码" : "邀请码（可选）"}
          required={Boolean(needsInvite && !ctx?.hasInviteHint)}
          hint={ctx?.hasInviteHint ? "已检测到邀请码线索，留空将自动使用" : undefined}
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
      )}

      <div className="space-y-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-3 text-[13px] leading-5 text-[var(--text)]">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={accept}
            onChange={(e) => setAccept(e.target.checked)}
            required
            className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
          <span>
            我同意遵守{" "}
            <Link href="/legal/terms" className="text-[var(--link)] underline">
              服务条款
            </Link>{" "}
            与{" "}
            <Link href="/legal/guidelines" className="text-[var(--link)] underline">
              社区准则
            </Link>
            <span className="ml-1 text-[12px] text-[var(--muted)]">
              （策略修订 v{ctx?.policyRevision ?? 1}）
            </span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={privacyRead}
            onChange={(e) => setPrivacyRead(e.target.checked)}
            required
            className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
          <span>
            我已阅读{" "}
            <Link href="/legal/privacy" className="text-[var(--link)] underline">
              隐私政策
            </Link>
          </span>
        </label>
      </div>

      <TurnstileWidget
        enabled={turnstileEnabled}
        siteKey={turnstileSiteKey}
        action="complete_signup"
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

      <Button type="submit" variant="primary" size="lg" fullWidth loading={loading} disabled={!ctx}>
        完成注册
      </Button>
    </form>
  );
}
