import type { Metadata } from "next";
import { AppearanceView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "外观品牌" };

export default async function AdminAppearancePage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <AppearanceView />;
}
