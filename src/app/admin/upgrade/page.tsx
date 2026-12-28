import * as React from "react";
import type { Metadata } from "next";
import { UpgradeView } from "@/ui/admin/views/UpgradeView";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "受控在线升级" };

export default async function AdminUpgradePage() {
  const guard = await requireAdminPageRole("owner");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense
      fallback={<div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载…</div>}
    >
      <UpgradeView />
    </React.Suspense>
  );
}
