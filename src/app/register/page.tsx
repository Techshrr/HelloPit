import type { Metadata } from "next";
import Link from "next/link";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { RegisterClient } from "./RegisterClient";

export const metadata: Metadata = {
  title: "注册",
};

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const regCtx = await readPublicRegistrationContext().catch(() => null);
  const initialMode: "open" | "hybrid" | "invite_only" | "closed" =
    !regCtx || !regCtx.enabled || regCtx.mode === "closed"
      ? regCtx?.mode === "closed" || regCtx?.enabled === false
        ? "closed"
        : "open"
      : regCtx.mode;
  const oneTapEnabled = Boolean(
    regCtx?.features.google && regCtx?.features.oneTap && regCtx?.googleClientId,
  );

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">注册账号</h1>
          <p className="text-sm text-[var(--color-text-muted)]">验证邮箱后即可设置用户名与密码。</p>
        </header>
        <RegisterClient
          initialMode={initialMode}
          oneTapEnabled={oneTapEnabled}
          googleClientId={regCtx?.googleClientId ?? null}
          turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
          turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
        />
      </div>
    </main>
  );
}
