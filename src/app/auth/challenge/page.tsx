import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { ChallengeClient } from "./ChallengeClient";

export const metadata: Metadata = {
  title: "二步验证",
};

export const dynamic = "force-dynamic";

export default async function AuthChallengePage() {
  const cookieStore = await cookies();
  const hasMfaCookie = Boolean(
    cookieStore.get("__Host-of_mfa")?.value || cookieStore.get("of_mfa")?.value,
  );

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/login" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回登录
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">二步验证</h1>
          <p className="text-sm text-[var(--color-text-muted)]">完成二步校验后方可进入社区或管理后台。</p>
        </header>
        <ChallengeClient hasMfaCookie={hasMfaCookie} />
      </div>
    </main>
  );
}
