import type { Metadata } from "next";
import { GiveawayDetailView } from "@/ui/admin";
import { requireAdminPageRole } from "../../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "活动详情与审核" };

export default async function AdminGiveawayDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;
  const { id } = await params;
  return <GiveawayDetailView giveawayId={id} actorRole={guard.role} />;
}
