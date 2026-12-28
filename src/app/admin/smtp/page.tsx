import type { Metadata } from "next";
import { IntegrationsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "SMTP 邮件服务" };

export default async function AdminSmtpPage() {
  const guard = await requireAdminPageRole("owner");
  if (!guard.allowed) return guard.element;
  return (
    <IntegrationsView
      title="SMTP 邮件服务（仅所有者）"
      description="配置 SMTP 主机、端口、TLS 与发件人信息，密码仅写不回显。支持发送受限测试邮件。"
      services={["smtp"]}
    />
  );
}
