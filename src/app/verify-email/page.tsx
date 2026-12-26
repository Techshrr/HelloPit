import type { Metadata } from "next";
import Link from "next/link";
import { VerifyEmailClient } from "./VerifyEmailClient";

export const metadata: Metadata = {
  title: "确认邮箱",
};

export const dynamic = "force-dynamic";

export default function VerifyEmailPage() {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">确认邮箱</h1>
          <p className="text-sm text-[var(--color-text-muted)]">打开页面不会自动核销，请显式点击下方按钮确认。</p>
        </header>
        <VerifyEmailClient />
      </div>
    </main>
  );
}
