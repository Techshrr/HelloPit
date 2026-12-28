import type { Metadata } from "next";
import { TagsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "标签管理" };

export default async function AdminTagsPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <TagsView />;
}
