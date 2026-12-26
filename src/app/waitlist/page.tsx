import type { Metadata } from "next";
import Link from "next/link";
import { WaitlistClient } from "./WaitlistClient";

export const metadata: Metadata = {
  title: "申请候补",
};

export const dynamic = "force-dynamic";

export default function WaitlistPage() {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">申请候补资格</h1>
          <p className="text-sm text-[var(--color-text-muted)]">验证邮箱后进入审核队列，通过将收到专属单次邀请码。</p>
        </header>
        <WaitlistClient />
      </div>
    </main>
  );
}
