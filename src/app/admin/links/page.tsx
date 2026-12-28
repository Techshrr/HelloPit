import { requireAdminPageRole } from "../_guard";
import { AdminPageHeader } from "@/ui/admin/AdminPageHeader";
import { AdminLinksClient } from "@/ui/outbound/AdminLinksClient";

export const dynamic = "force-dynamic";

export default async function AdminLinksPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="外链策略与域名管理"
        description="按不可变修订管理阻断/警示/标准确认规则，提供无原文留痕的模拟判定、举报处理与去标识日汇总。"
      />
      <AdminLinksClient />
    </div>
  );
}
