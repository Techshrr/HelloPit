import type { Metadata } from "next";
import Link from "next/link";
import { sanitizeReturnTo } from "@/lib/http/security";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { LoginClient } from "./LoginClient";

export const metadata: Metadata = {
  title: "登录",
};

export const dynamic = "force-dynamic";

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  email_conflict:
    "该邮箱已关联现有账号。请先使用原账号登录，再到「安全设置」主动发起绑定。",
  account_restricted: "当前账号已被限制或封禁，无法登录。如有疑问请查看申诉或联系站务。",
  oauth_cancelled: "已取消第三方授权，你仍可使用邮箱登录。",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string; error?: string }>;
}) {
  const params = await searchParams;
  const returnTo = sanitizeReturnTo(params.returnTo, "/");
  const regCtx = await readPublicRegistrationContext().catch(() => null);
  const oneTapEnabled = Boolean(
    regCtx?.features.google && regCtx?.features.oneTap && regCtx?.googleClientId,
  );
  const errorMessage = params.error
    ? (OAUTH_ERROR_MESSAGES[params.error] ?? "未完成授权，你仍可使用邮箱登录")
    : null;

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">登录</h1>
          <p className="text-sm text-[var(--color-text-muted)]">使用邮箱或已绑定的第三方账号继续。</p>
        </header>
        {errorMessage && (
          <div
            role="alert"
            className="mb-4 rounded-md border border-[var(--color-danger-line)] bg-[var(--color-danger-soft)] px-3 py-2 text-sm text-[var(--color-danger)]"
          >
            {errorMessage}
          </div>
        )}
        <LoginClient
          returnTo={returnTo}
          oneTapEnabled={oneTapEnabled}
          googleClientId={regCtx?.googleClientId ?? null}
          turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
          turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
        />
      </div>
    </main>
  );
}
