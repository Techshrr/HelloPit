import { ReauthRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildSessionSetCookieHeader } from "@/modules/identity/cookies";
import {
  CSRF_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  assertWriteRequestSecurity,
  buildNamedClearCookieHeader,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getAuthRateLimiter,
  getBrowserHash,
  issueCsrfToken,
  parseRequestBody,
  readReauthCookie,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  buildHashKeyForRateLimit,
  performRecentReauth,
} from "@/modules/identity/local-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const { data } = await parseRequestBody(request);
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const cookieProof = readReauthCookie(request, names);
    const proof =
      typeof data.proof === "string" && data.proof.trim()
        ? data.proof.trim()
        : cookieProof ?? undefined;

    const parsed = ReauthRequestSchema.parse({
      ...data,
      ...(proof ? { proof } : {}),
    });

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("reauth:user", session.user.id),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const rotated = await performRecentReauth({
      session,
      password: parsed.password,
      totp: parsed.totp,
      proof: parsed.proof,
      browserHash: getBrowserHash(request, names),
      agentLabel: request.headers.get("user-agent"),
    });

    const { browserHash } = ensureBrowserId(request, names);
    const newCsrf = issueCsrfToken(
      {
        session: rotated.session,
        user: session.user,
        recentlyElevated: true,
      },
      browserHash,
    );

    const headers = new Headers();
    const cookies = [
      buildSessionSetCookieHeader(rotated.rawToken, {
        policy: names.session,
        expiresAt: rotated.session.expiresAt,
      }),
      buildNamedSetCookieHeader({
        name: names.csrf,
        value: newCsrf,
        maxAgeSeconds: CSRF_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
    ];
    if (proof) {
      cookies.push(
        buildNamedClearCookieHeader({
          name: names.reauth,
          secure: names.secure,
        }),
      );
    }
    appendSetCookies(headers, cookies);

    return apiOk(
      {
        next: "done" as const,
        redirect: "/settings/security",
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.reauth", noStore: true },
);
