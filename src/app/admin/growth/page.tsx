import type { Metadata } from "next";
import { GrowthView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "成长规则" };

export default async function AdminGrowthPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <GrowthView role={guard.role} />;
}
