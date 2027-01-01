import { RegisterRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  getBrowserHash,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  buildHashKeyForRateLimit,
  requestEmailRegistration,
} from "@/modules/identity/local-auth";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import {
  evaluateRegistrationAvailability,
  toRegistrationUnavailableError,
} from "@/modules/identity/registration-availability";
import { assertTurnstileIfEnabled } from "@/modules/identity/turnstile-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);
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

    const parsed = RegisterRequestSchema.parse({
      email: data.email,
      ...(typeof data.invite === "string" && data.invite.trim()
        ? { invite: data.invite }
        : {}),
      ...(typeof data.turnstile === "string" && data.turnstile.trim()
        ? { turnstile: data.turnstile }
        : {}),
    });

    const limiter = getAuthRateLimiter();
    const ip = getClientIpAddress(request);
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("reg:ip", ip),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("reg:email", parsed.email),
      limit: 5,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const availability = await evaluateRegistrationAvailability();
    if (!availability.available) {
      throw toRegistrationUnavailableError(availability);
    }

    const regCtx = await readPublicRegistrationContext();
    await assertTurnstileIfEnabled({
      enabled: regCtx.features.turnstile,
      token: parsed.turnstile,
      appUrl,
      action: "register",
      remoteIp: ip,
    });
    const result = await requestEmailRegistration({
      email: parsed.email,
      inviteCode: parsed.invite ?? null,
      browserHash: getBrowserHash(request, names),
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    return apiOk(result, requestId, { status: 202, noStore: true });
  },
  { routeName: "auth.register", noStore: true },
);
