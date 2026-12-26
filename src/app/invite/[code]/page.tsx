import type { Metadata } from "next";
import Link from "next/link";
import { inspectInviteCode } from "@/modules/invites";
import { InviteClient } from "./InviteClient";

export const metadata: Metadata = {
  title: "受邀加入",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function InvitePage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  // GET 只读预览，绝不核销、不写入数据库
  const inspected = code === "redeem" ? { valid: false } : await inspectInviteCode(code);

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-64px)] w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm">
        <header className="mb-6 space-y-1">
          <Link href="/" className="text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            返回社区
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-text)]">受邀加入</h1>
          <p className="text-sm text-[var(--color-text-muted)]">确认邀请码后将为你保留 15 分钟线索。</p>
        </header>
        <InviteClient
          initialCode={code === "redeem" ? "" : code}
          initialValid={inspected.valid}
          expiresAt={inspected.expiresAt}
          remainingUses={inspected.remainingUses}
        />
      </div>
    </main>
  );
}
