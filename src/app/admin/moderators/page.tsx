import * as React from "react";
import type { Metadata } from "next";
import { ModeratorsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "版主任命" };

export default async function AdminModeratorsPage() {
  const guard = await requireAdminPageRole("owner");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense fallback={<div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载…</div>}>
      <ModeratorsView />
    </React.Suspense>
  );
}
