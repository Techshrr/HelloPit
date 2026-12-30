import type { Metadata } from "next";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { evaluateRegistrationAvailability } from "@/modules/identity/registration-availability";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { CompleteSignupClient } from "./CompleteSignupClient";

export const metadata: Metadata = {
  title: "完成注册",
};

export const dynamic = "force-dynamic";

export default async function CompleteSignupPage() {
  const [brand, regCtx, availability] = await Promise.all([
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
    evaluateRegistrationAvailability(),
  ]);

  const initialAvailable = Boolean(availability.available && regCtx);

  return (
    <AuthShell
      brand={brand}
      title="完成注册"
      subtitle={
        initialAvailable
          ? "选择你的用户名并确认社区条款。"
          : "当前站点暂未开放新用户注册。"
      }
    >
      <CompleteSignupClient
        initialAvailable={initialAvailable}
        initialUnavailableMessage={
          initialAvailable
            ? null
            : (availability.message || "当前无法读取站点注册配置，已暂停新用户注册。")
        }
        turnstileEnabled={Boolean(
          initialAvailable && regCtx?.features.turnstile && regCtx?.turnstileSiteKey,
        )}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
