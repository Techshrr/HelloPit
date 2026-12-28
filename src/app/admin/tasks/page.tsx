import type { Metadata } from "next";
import { TasksView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "任务运营" };

export default async function AdminTasksPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  return <TasksView />;
}
