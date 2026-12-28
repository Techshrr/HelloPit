import type { Metadata } from "next";
import { BadgesView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "徽章管理" };

export default async function AdminBadgesPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <BadgesView />;
}
