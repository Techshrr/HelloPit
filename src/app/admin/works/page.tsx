import * as React from "react";
import type { Metadata } from "next";
import { WorksModerationView } from "@/ui/admin/views/WorksModerationView";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "作品与模块" };

export default async function AdminWorksPage() {
  const guard = await requireAdminPageRole("moderator");
  if (!guard.allowed) return guard.element;
  return (
    <React.Suspense
      fallback={
        <div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">
          正在加载作品审核队列…
        </div>
      }
    >
      <WorksModerationView role={guard.role} currentUserId={guard.userId} />
    </React.Suspense>
  );
}
