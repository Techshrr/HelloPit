import type { Metadata } from "next";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { VerifyEmailClient } from "./VerifyEmailClient";

export const metadata: Metadata = {
  title: "确认邮箱",
};

export const dynamic = "force-dynamic";

export default async function VerifyEmailPage() {
  const brand = await getPublicSiteBrand();

  return (
    <AuthShell
      brand={brand}
      title="确认邮箱"
      subtitle="打开页面不会自动核销令牌，请显式点击下方按钮确认。"
    >
      <VerifyEmailClient />
    </AuthShell>
  );
}
