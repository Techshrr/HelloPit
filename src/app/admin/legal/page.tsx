import { requireAdminPageRole } from "../_guard";
import { AdminPageHeader } from "@/ui/admin/AdminPageHeader";
import { AdminLegalClient } from "@/ui/legal/AdminLegalClient";

export const dynamic = "force-dynamic";

export default async function AdminLegalPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="法律文档与版本发布"
        description="管理 7 份中英文法律模板的草稿与不可变版本发布，重大变更触发强制重签（仅挡写入）。"
      />
      <AdminLegalClient />
    </div>
  );
}
