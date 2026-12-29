import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ForgotPasswordClient } from "./ForgotPasswordClient";

export const metadata: Metadata = {
  title: "忘记密码",
};

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage() {
  const [brand, regCtx] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
  ]);

  return (
    <AuthShell
      brand={brand}
      title="找回密码"
      subtitle="输入绑定邮箱，我们会发送下一步说明。"
    >
      <ForgotPasswordClient
        turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
