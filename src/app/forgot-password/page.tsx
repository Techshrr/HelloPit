import type { Metadata } from "next";
import Link from "next/link";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { ForgotPasswordClient } from "./ForgotPasswordClient";

export const metadata: Metadata = {
  title: "忘记密码",
};

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage() {
  const regCtx = await readPublicRegistrationContext().catch(() => null);
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">找回密码</h1>
          <p className="text-sm text-[var(--color-text-muted)]">输入绑定邮箱，我们会发送下一步说明。</p>
        </header>
        <ForgotPasswordClient
          turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
          turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
        />
      </div>
    </main>
  );
}
