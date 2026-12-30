import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { evaluatePasswordResetAvailability } from "@/modules/identity/registration-availability";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ForgotPasswordClient } from "./ForgotPasswordClient";

export const metadata: Metadata = {
  title: "忘记密码",
};

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage() {
  const [brand, regCtx, resetAvailability] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
    evaluatePasswordResetAvailability(),
  ]);

  return (
    <AuthShell
      brand={brand}
      title="找回密码"
      subtitle={
        resetAvailability.available
          ? "输入绑定邮箱，我们会发送下一步说明。"
          : "当前环境暂不支持自助邮件找回密码。"
      }
    >
      <ForgotPasswordClient
        initialMailAvailable={resetAvailability.available}
        initialUnavailableMessage={resetAvailability.available ? null : resetAvailability.message}
        turnstileEnabled={Boolean(
          resetAvailability.available && regCtx?.features.turnstile && regCtx?.turnstileSiteKey,
        )}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
