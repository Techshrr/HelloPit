import { cookies, headers } from "next/headers";
import { hashToken } from "@/lib/crypto";
import { createCsrfToken } from "@/lib/http/security";
import { getServerSession } from "@/modules/account/server-auth";
import {
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  issueOutboundChallenge,
  resolveOutboundRefForPage,
} from "@/modules/outbound";
import { JumpCard } from "@/ui/outbound";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";

function getCsrfSecret(): string {
  return (
    process.env.CSRF_SECRET?.trim() ||
    process.env.SESSION_PEPPER?.trim() ||
    process.env.APP_ENCRYPTION_KEY?.trim() ||
    "openforum-outbound-dev-csrf-secret"
  );
}

/**
 * 独立外链确认页（X027, X028, X030, X031, X038）：
 * - GET 永不触发外跳
 * - 实时复核来源可见性与规则版本
 * - 签发 5 分钟绑定挑战 + CSRF 隐藏域
 * - 无 JS 完全可用
 */
export default async function JumpRefPage({
  params,
}: {
  params: Promise<{ ref: string }>;
}) {
  const [{ ref }, headerList, cookieStore, session, brand] = await Promise.all([
    params,
    headers(),
    cookies(),
    getServerSession(),
    getPublicSiteBrand(),
  ]);

  const appUrl = resolveAppUrl();
  const names = resolveAuthCookieNames(appUrl);
  const origin = (() => {
    try {
      return new URL(appUrl).origin;
    } catch {
      return "http://127.0.0.1:3000";
    }
  })();

  const resolved = await resolveOutboundRefForPage({
    ref,
    origin,
  });

  const browserCookie = cookieStore.get(names.browser)?.value ?? null;
  const userAgent = headerList.get("user-agent") ?? "";
  const bindingHash = browserCookie
    ? hashToken(`browser:${browserCookie}`)
    : hashToken(`jump_ua:${ref}:${userAgent}`);
  const csrfSubject = session
    ? `s:${session.session.id}`
    : browserCookie
      ? `b:${bindingHash}`
      : `u:${bindingHash}`;

  let csrfToken: string | undefined;
  let challenge: string | undefined;
  if (resolved.status === "ready" && resolved.urlDigest) {
    csrfToken = createCsrfToken(getCsrfSecret(), csrfSubject);
    challenge = await issueOutboundChallenge({
      ref,
      browserHash: bindingHash,
      policyRevision: resolved.policyRevision ?? 0,
      urlDigest: resolved.urlDigest,
      userId: session?.user.id ?? null,
    });
  } else if (resolved.status === "blocked" && session) {
    csrfToken = createCsrfToken(getCsrfSecret(), `s:${session.session.id}`);
  }

  return (
    <JumpCard
      siteName={brand.name}
      status={resolved.status}
      refId={resolved.ref}
      classification={resolved.classification}
      backHref={resolved.backHref}
      backLabel={resolved.backLabel}
      csrfToken={csrfToken}
      challenge={challenge}
      sourceUnavailableMessage={resolved.sourceUnavailableMessage}
      workNotice={resolved.workNotice}
      isLoggedIn={Boolean(session)}
      contactEmail={process.env.SITE_CONTACT_EMAIL?.trim() || undefined}
    />
  );
}
