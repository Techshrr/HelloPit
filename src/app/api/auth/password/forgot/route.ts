import { ForgotPasswordRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import { requestPasswordReset } from "@/modules/identity/password-email";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { evaluatePasswordResetAvailability } from "@/modules/identity/registration-availability";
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

    const parsed = ForgotPasswordRequestSchema.parse(data);

    const ip = getClientIpAddress(request);
    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("forgot:ip", ip),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("forgot:email", parsed.email),
      limit: 5,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const resetAvailability = await evaluatePasswordResetAvailability();
    if (!resetAvailability.available) {
      throw new AppError(
        resetAvailability.reason === "maintenance_mode"
          ? "MAINTENANCE_MODE"
          : "DEPENDENCY_UNAVAILABLE",
        {
          message: resetAvailability.message,
          details: { reason: resetAvailability.reason ?? "mail_unavailable" },
        },
      );
    }

    const regCtx = await readPublicRegistrationContext();
    await assertTurnstileIfEnabled({
      enabled: regCtx.features.turnstile,
      token: parsed.turnstile,
      appUrl,
      action: "password_forgot",
      remoteIp: ip,
    });
    const result = await requestPasswordReset({
      email: parsed.email,
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    return apiOk(result, requestId, { status: 202, noStore: true });
  },
  { routeName: "auth.password.forgot", noStore: true },
);
