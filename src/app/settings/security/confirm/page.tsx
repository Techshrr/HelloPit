import type { Metadata } from "next";
import Link from "next/link";
import { SecurityConfirmClient } from "./SecurityConfirmClient";

export const metadata: Metadata = {
  title: "安全变更确认",
};

export const dynamic = "force-dynamic";

export default function SecurityConfirmPage() {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/settings/security" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回安全设置
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">安全变更确认</h1>
          <p className="text-sm text-[var(--color-text-muted)]">打开页面不会执行修改，请核对后显式提交。</p>
        </header>
        <SecurityConfirmClient />
      </div>
    </main>
  );
}
