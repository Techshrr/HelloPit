import * as React from "react";
import type { Metadata } from "next";
import { ModerationView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "举报队列" };

export default async function AdminReportsPage() {
  const guard = await requireAdminPageRole("moderator");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense fallback={<div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载…</div>}>
      <ModerationView defaultStatus="reported" />
    </React.Suspense>
  );
}
