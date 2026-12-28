import { LoginRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildSessionSetCookieHeader } from "@/modules/identity/cookies";
import {
  BROWSER_COOKIE_MAX_AGE_SECONDS,
  CSRF_COOKIE_MAX_AGE_SECONDS,
  appendSetCookies,
  assertWriteRequestSecurity,
  buildNamedSetCookieHeader,
  ensureBrowserId,
  getAuthRateLimiter,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  issueCsrfToken,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
  safeRedirectPath,
} from "@/modules/identity/http-helpers";
import {
  buildHashKeyForRateLimit,
  loginWithPassword,
} from "@/modules/identity/local-auth";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { assertTurnstileIfEnabled } from "@/modules/identity/turnstile-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const existingSession = await getCurrentSessionFromRequest(request, appUrl);
    const { data } = await parseRequestBody(request);
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session: existingSession,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const parsed = LoginRequestSchema.parse({
      email: data.email,
      password: data.password,
      ...(typeof data.returnTo === "string" && data.returnTo.trim()
        ? { returnTo: data.returnTo }
        : {}),
      ...(typeof data.turnstile === "string" && data.turnstile.trim()
        ? { turnstile: data.turnstile }
        : {}),
    });

    const limiter = getAuthRateLimiter();
    const ip = getClientIpAddress(request);
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("login:ip", ip),
      limit: 30,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("login:email", parsed.email),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const regCtx = await readPublicRegistrationContext();
    await assertTurnstileIfEnabled({
      enabled: regCtx.features.turnstile,
      token: parsed.turnstile,
      appUrl,
      action: "login",
      remoteIp: ip,
    });

    const { browserId, browserHash, isNew } = ensureBrowserId(request, names);
    const result = await loginWithPassword({
      email: parsed.email,
      password: parsed.password,
      agentLabel: request.headers.get("user-agent"),
      browserHash,
    });

    const headers = new Headers();
    const cookies: string[] = [];
    if (isNew) {
      cookies.push(
        buildNamedSetCookieHeader({
          name: names.browser,
          value: browserId,
          maxAgeSeconds: BROWSER_COOKIE_MAX_AGE_SECONDS,
          secure: names.secure,
          httpOnly: true,
          sameSite: "lax",
        }),
      );
    }

    if (result.next === "mfa") {
      appendSetCookies(headers, cookies);
      return apiOk(
        {
          next: "mfa" as const,
          challengeId: result.challengeToken,
          redirect: "/auth/challenge",
        },
        requestId,
        { status: 200, noStore: true, headers },
      );
    }

    const sessionCookie = buildSessionSetCookieHeader(result.session.rawToken, {
      policy: names.session,
      expiresAt: result.session.session.expiresAt,
    });
    const newCsrf = issueCsrfToken(
      {
        session: result.session.session,
        user: {
          ...result.user,
          status: "active",
          authEpoch: result.session.session.epoch,
          mfaEnabled: false,
        },
        recentlyElevated: false,
      },
      browserHash,
    );
    cookies.push(sessionCookie);
    cookies.push(
      buildNamedSetCookieHeader({
        name: names.csrf,
        value: newCsrf,
        maxAgeSeconds: CSRF_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
    );
    appendSetCookies(headers, cookies);

    return apiOk(
      {
        next: "done" as const,
        redirect: safeRedirectPath(parsed.returnTo, "/"),
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.login", noStore: true },
);
