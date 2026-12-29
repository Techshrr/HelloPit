import type { Metadata } from "next";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { WaitlistClient } from "./WaitlistClient";

export const metadata: Metadata = {
  title: "申请候补",
};

export const dynamic = "force-dynamic";

export default async function WaitlistPage() {
  const brand = await getPublicSiteBrand();

  return (
    <AuthShell
      brand={brand}
      title="申请候补资格"
      subtitle="验证邮箱后进入审核队列，通过将收到专属单次邀请码。"
    >
      <WaitlistClient />
    </AuthShell>
  );
}
