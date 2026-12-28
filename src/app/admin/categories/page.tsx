import type { Metadata } from "next";
import { CategoriesView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "分类管理" };

export default async function AdminCategoriesPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <CategoriesView />;
}
