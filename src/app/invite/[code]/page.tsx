import type { Metadata } from "next";
import { inspectInviteCode } from "@/modules/invites";
import { evaluateRegistrationAvailability } from "@/modules/identity/registration-availability";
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
  const [{ code }, brand, availability] = await Promise.all([
    params,
    getPublicSiteBrand(),
    evaluateRegistrationAvailability(),
  ]);
  // GET 只读预览，绝不核销、不写入数据库
  const inspected = code === "redeem" ? { valid: false } : await inspectInviteCode(code);

  return (
    <AuthShell
      brand={brand}
      title="受邀加入"
      subtitle={
        availability.available
          ? "确认邀请码后将为你保留 15 分钟线索。"
          : "当前站点暂未开放新用户注册，请稍后再试或直接登录。"
      }
    >
      <InviteClient
        initialCode={code === "redeem" ? "" : code}
        initialValid={inspected.valid}
        expiresAt={inspected.expiresAt}
        remainingUses={inspected.remainingUses}
        initialRegistrationAvailable={availability.available}
        initialUnavailableMessage={availability.available ? null : availability.message}
      />
    </AuthShell>
  );
}
