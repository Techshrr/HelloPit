import * as React from "react";
import type { Metadata } from "next";
import { GiveawaysView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "抽奖活动" };

export default async function AdminGiveawaysPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense fallback={<div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载…</div>}>
      <GiveawaysView />
    </React.Suspense>
  );
}
