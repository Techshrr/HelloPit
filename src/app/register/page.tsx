import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { RegisterClient } from "./RegisterClient";

export const metadata: Metadata = {
  title: "注册",
};

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const [brand, regCtx] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
  ]);
  const initialMode: "open" | "hybrid" | "invite_only" | "closed" =
    !regCtx || !regCtx.enabled || regCtx.mode === "closed"
      ? regCtx?.mode === "closed" || regCtx?.enabled === false
        ? "closed"
        : "open"
      : regCtx.mode;
  const oneTapEnabled = Boolean(
    regCtx?.features.google && regCtx?.features.oneTap && regCtx?.googleClientId,
  );

  return (
    <AuthShell
      brand={brand}
      title="注册账号"
      subtitle="验证邮箱后即可设置用户名与密码。"
    >
      <RegisterClient
        initialMode={initialMode}
        oneTapEnabled={oneTapEnabled}
        googleClientId={regCtx?.googleClientId ?? null}
        turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
