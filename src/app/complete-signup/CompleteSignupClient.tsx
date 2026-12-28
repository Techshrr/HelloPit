"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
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
  policyRevision: number;
  mandatoryLegalDocs: LegalDocSummary[];
  hasInviteHint?: boolean;
  inviteBypassed?: boolean;
}

export function CompleteSignupClient({
  turnstileEnabled = false,
  turnstileSiteKey = null,
}: {
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string | null;
}) {
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [ctx, setCtx] = useState<SignupContext | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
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

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !ctx) return;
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

  if (ctx && !ctx.active) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="rounded-md border border-[var(--color-danger-line)] bg-[var(--color-danger-soft)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          待注册会话已过期或不存在，请重新验证邮箱或第三方账号。
        </div>
        <Link href="/register" className="inline-block text-sm text-[var(--color-accent)] hover:underline">
          重新注册
        </Link>
      </div>
    );
  }

  const needsInvite =
    !ctx?.inviteBypassed &&
    (ctx?.registrationMode === "invite_only" || ctx?.registrationMode === "hybrid");

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {ctx?.maskedEmail && (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text)]">
          已验证邮箱：<strong>{ctx.maskedEmail}</strong>
        </div>
      )}

      {ctx?.inviteBypassed && (
        <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-2 text-sm text-[var(--color-text)]">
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

      <div className="space-y-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3 text-sm">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={accept}
            onChange={(e) => setAccept(e.target.checked)}
            required
            className="mt-1 h-4 w-4"
          />
          <span>
            我同意遵守{" "}
            <Link href="/legal/terms" className="underline">
              服务条款
            </Link>{" "}
            与{" "}
            <Link href="/legal/guidelines" className="underline">
              社区准则
            </Link>
            （策略修订 v{ctx?.policyRevision ?? 1}）
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={privacyRead}
            onChange={(e) => setPrivacyRead(e.target.checked)}
            required
            className="mt-1 h-4 w-4"
          />
          <span>
            我已阅读{" "}
            <Link href="/legal/privacy" className="underline">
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
          className="rounded-md border border-[var(--color-danger-line)] bg-[var(--color-danger-soft)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" className="w-full" loading={loading} disabled={!ctx}>
        完成注册
      </Button>
    </form>
  );
}
