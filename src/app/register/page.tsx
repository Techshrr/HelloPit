import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { evaluateRegistrationAvailability } from "@/modules/identity/registration-availability";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { RegisterClient } from "./RegisterClient";

export const metadata: Metadata = {
  title: "注册",
};

export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const [brand, regCtx, availability] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
    evaluateRegistrationAvailability(),
  ]);

  // 严格 fail-closed：不可用或配置读取异常时一律降级为 closed，绝不回退 open
  const initialAvailable = Boolean(availability.available && regCtx);
  const initialMode: "open" | "hybrid" | "invite_only" | "closed" = initialAvailable
    ? availability.effectiveMode
    : "closed";
  const initialUnavailableMessage = !initialAvailable
    ? availability.message || "当前无法读取站点注册配置，已暂停新用户注册。"
    : null;
  const oneTapEnabled = Boolean(
    initialAvailable &&
      regCtx?.features.google &&
      regCtx?.features.oneTap &&
      regCtx?.googleClientId,
  );

  return (
    <AuthShell
      brand={brand}
      title="注册账号"
      subtitle={
        initialAvailable
          ? "验证邮箱后即可设置用户名与密码。"
          : "当前站点暂未开放新用户注册，已有账号仍可正常登录。"
      }
    >
      <RegisterClient
        initialMode={initialMode}
        initialAvailable={initialAvailable}
        initialUnavailableReason={availability.reason}
        initialUnavailableMessage={initialUnavailableMessage}
        oneTapEnabled={oneTapEnabled}
        googleClientId={regCtx?.googleClientId ?? null}
        turnstileEnabled={Boolean(
          initialAvailable && regCtx?.features.turnstile && regCtx?.turnstileSiteKey,
        )}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
