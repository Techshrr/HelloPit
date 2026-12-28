import { requireAdminPageRole } from "../_guard";
import { AdminPageHeader } from "@/ui/admin/AdminPageHeader";
import { AdminPrivacyClient } from "@/ui/privacy/AdminPrivacyClient";

export const dynamic = "force-dynamic";

export default async function AdminPrivacyPage() {
  const guard = await requireAdminPageRole("admin");
  if (!guard.allowed) return guard.element;

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="隐私权利工单"
        description="查看和处理数据导出与账号注销冷静期工单，所有操作写入不可变审计日志。"
      />
      <AdminPrivacyClient />
    </div>
  );
}
