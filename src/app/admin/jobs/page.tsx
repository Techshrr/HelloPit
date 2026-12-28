import * as React from "react";
import type { Metadata } from "next";
import { JobsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "后台任务队列" };

export default async function AdminJobsPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense fallback={<div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载…</div>}>
      <JobsView actorRole={guard.role} />
    </React.Suspense>
  );
}
