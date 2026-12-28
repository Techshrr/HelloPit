import type { Metadata } from "next";
import { AnnouncementsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "公告管理" };

export default async function AdminAnnouncementsPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <AnnouncementsView />;
}
