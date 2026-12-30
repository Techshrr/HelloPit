import type { Metadata } from "next";
import { sanitizeReturnTo } from "@/lib/http/security";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { AuthShell } from "@/ui/auth";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { LoginClient } from "./LoginClient";

export const metadata: Metadata = {
  title: "登录",
};

export const dynamic = "force-dynamic";

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  email_conflict:
    "该邮箱已关联现有账号。请先使用原账号登录，再到「安全设置」主动发起绑定，系统不会仅凭同邮箱自动合并账号。",
  account_restricted: "当前账号已被限制或封禁，无法登录。如有疑问请查看申诉或联系站务。",
  oauth_cancelled: "已取消第三方授权，你仍可使用邮箱登录。",
  oauth_failed: "第三方授权未完成，请稍后重试或改用邮箱登录。",
  oauth_disabled: "当前站点未启用该第三方登录方式，请使用邮箱登录。",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string; error?: string }>;
}) {
  const [params, brand, regCtx] = await Promise.all([
    searchParams,
    getPublicSiteBrand(),
    readPublicRegistrationContext().catch(() => null),
  ]);
  const returnTo = sanitizeReturnTo(params.returnTo, "/");
  const googleEnabled = Boolean(regCtx ? regCtx.features.google : brand.config.features.google);
  const githubEnabled = Boolean(regCtx ? regCtx.features.github : brand.config.features.github);
  const hasOAuth = googleEnabled || githubEnabled;
  const oneTapEnabled = Boolean(
    googleEnabled && regCtx?.features.oneTap && regCtx?.googleClientId,
  );
  const subtitle = hasOAuth
    ? "使用邮箱或已绑定的第三方账号继续。"
    : "使用注册邮箱和密码登录你的账号。";
  const errorMessage = params.error
    ? (OAUTH_ERROR_MESSAGES[params.error] ?? "未完成授权，你仍可使用邮箱登录")
    : null;

  return (
    <AuthShell
      brand={brand}
      title={`登录 ${brand.shortName || brand.name}`}
      subtitle={subtitle}
      alert={errorMessage}
    >
      <LoginClient
        returnTo={returnTo}
        initialGoogleEnabled={googleEnabled}
        initialGithubEnabled={githubEnabled}
        oneTapEnabled={oneTapEnabled}
        googleClientId={regCtx?.googleClientId ?? null}
        turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
        turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
      />
    </AuthShell>
  );
}
