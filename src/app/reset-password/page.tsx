import type { Metadata } from "next";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ResetPasswordClient } from "./ResetPasswordClient";

export const metadata: Metadata = {
  title: "重置密码",
};

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage() {
  const brand = await getPublicSiteBrand();

  return (
    <AuthShell
      brand={brand}
      title="设置新密码"
      subtitle="重置完成后所有旧设备会话需重新登录。"
    >
      <ResetPasswordClient />
    </AuthShell>
  );
}
