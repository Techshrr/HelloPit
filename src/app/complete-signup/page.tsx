import type { Metadata } from "next";
import Link from "next/link";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { CompleteSignupClient } from "./CompleteSignupClient";

export const metadata: Metadata = {
  title: "完成注册",
};

export const dynamic = "force-dynamic";

export default async function CompleteSignupPage() {
  const regCtx = await readPublicRegistrationContext().catch(() => null);
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">完成注册</h1>
          <p className="text-sm text-[var(--color-text-muted)]">选择你的用户名并确认社区条款。</p>
        </header>
        <CompleteSignupClient
          turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
          turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
        />
      </div>
    </main>
  );
}
