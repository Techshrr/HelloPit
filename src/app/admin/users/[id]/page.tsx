import type { Metadata } from "next";
import { UserDetailView } from "@/ui/admin";
import { requireAdminPageRole } from "../../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "用户详情" };

export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  const { id } = await params;
  return <UserDetailView userId={id} actorRole={guard.role} />;
}
