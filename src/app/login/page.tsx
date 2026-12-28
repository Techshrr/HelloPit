import type { Metadata } from "next";
import Link from "next/link";
import { sanitizeReturnTo } from "@/lib/http/security";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { SiteBrand } from "@/ui/brand/SiteBrand";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { LoginClient } from "./LoginClient";

export const metadata: Metadata = {
  title: "登录",
};

export const dynamic = "force-dynamic";

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  email_conflict:
    "该邮箱已关联现有账号。请先使用原账号登录，再到「安全设置」主动发起绑定。",
  account_restricted: "当前账号已被限制或封禁，无法登录。如有疑问请查看申诉或联系站务。",
  oauth_cancelled: "已取消第三方授权，你仍可使用邮箱登录。",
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
  const oneTapEnabled = Boolean(
    regCtx?.features.google && regCtx?.features.oneTap && regCtx?.googleClientId,
  );
  const errorMessage = params.error
    ? (OAUTH_ERROR_MESSAGES[params.error] ?? "未完成授权，你仍可使用邮箱登录")
    : null;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[440px] flex-col justify-center px-5 py-10">
      <div className="mb-5 flex items-center justify-between gap-3">
        <SiteBrand
          name={brand.name}
          shortName={brand.shortName}
          logoUrl={brand.logoUrl}
          darkLogoUrl={brand.darkLogoUrl}
          iconUrl={brand.iconUrl}
          brandVersion={brand.brandVersion}
        />
        <Link href="/" className="shrink-0 text-[13px] font-medium text-[var(--muted)] hover:text-[var(--text)] hover:underline">
          返回社区
        </Link>
      </div>
      <div className="of-panel p-6 shadow-xs">
        <header className="mb-5 space-y-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-tight text-[var(--text)]">
            登录 {brand.shortName || brand.name}
          </h1>
          <p className="m-0 text-[14px] text-[var(--muted)]">使用邮箱或已绑定的第三方账号继续。</p>
        </header>
        {errorMessage && (
          <div
            role="alert"
            className="mb-4 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[14px] text-[var(--danger)]"
          >
            {errorMessage}
          </div>
        )}
        <LoginClient
          returnTo={returnTo}
          oneTapEnabled={oneTapEnabled}
          googleClientId={regCtx?.googleClientId ?? null}
          turnstileEnabled={Boolean(regCtx?.features.turnstile && regCtx?.turnstileSiteKey)}
          turnstileSiteKey={regCtx?.turnstileSiteKey ?? null}
        />
      </div>
    </main>
  );
}
