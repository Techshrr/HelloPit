import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { CompleteSignupClient } from "./CompleteSignupClient";

export const metadata: Metadata = {
  title: "完成注册",
};

export const dynamic = "force-dynamic";

export default async function CompleteSignupPage() {
  const [brand, regCtx] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
  ]);

  return (
    <AuthShell
      brand={brand}
      title="完成注册"
      subtitle="选择你的用户名并确认社区条款。"
    >
      <CompleteSignupClient
        turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
