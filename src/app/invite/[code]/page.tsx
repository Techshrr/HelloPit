import type { Metadata } from "next";
import { inspectInviteCode } from "@/modules/invites";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { InviteClient } from "./InviteClient";

export const metadata: Metadata = {
  title: "受邀加入",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function InvitePage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const [{ code }, brand] = await Promise.all([params, getPublicSiteBrand()]);
  // GET 只读预览，绝不核销、不写入数据库
  const inspected = code === "redeem" ? { valid: false } : await inspectInviteCode(code);

  return (
    <AuthShell
      brand={brand}
      title="受邀加入"
      subtitle="确认邀请码后将为你保留 15 分钟线索。"
    >
      <InviteClient
        initialCode={code === "redeem" ? "" : code}
        initialValid={inspected.valid}
        expiresAt={inspected.expiresAt}
        remainingUses={inspected.remainingUses}
      />
    </AuthShell>
  );
}
