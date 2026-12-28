import type { Metadata } from "next";
import { IntegrationsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "存储与检索" };

export default async function AdminStoragePage() {
  const guard = await requireAdminPageRole("owner");
  if (!guard.allowed) return guard.element;
  return (
    <IntegrationsView
      title="存储与检索状态（仅所有者）"
      description="检查对象存储与 Meilisearch 检索引擎的连通状态。切换存储后端须走离线迁移流程。"
      services={["storage", "meilisearch"]}
    />
  );
}
