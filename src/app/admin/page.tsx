import type { Metadata } from "next";
import { OverviewView } from "@/ui/admin";
import { requireAdminPageRole } from "./_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "概览" };

export default async function AdminOverviewPage() {
  const guard = await requireAdminPageRole("moderator");
  if (!guard.allowed) return guard.element;
  return <OverviewView role={guard.role} />;
}
