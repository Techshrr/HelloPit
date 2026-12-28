import type { Metadata } from "next";
import { IntegrationsView } from "@/ui/admin";
import { requireAdminPageRole } from "../_guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "登录与认证" };

export default async function AdminAuthPage() {
  const guard = await requireAdminPageRole("owner");
  if (!guard.allowed) return guard.element;
  return (
    <IntegrationsView
      title="登录与认证集成（仅所有者）"
      description="管理 Google OAuth、GitHub OAuth 与 Turnstile 人机校验状态与启停。密钥由环境变量注入，后台绝不回显。"
      services={["google", "github", "turnstile"]}
    />
  );
}
