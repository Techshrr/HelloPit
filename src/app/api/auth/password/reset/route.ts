import { ResetPasswordRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildClearSessionCookieHeader } from "@/modules/identity/cookies";
import {
  appendSetCookies,
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  getClientIpAddress,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import { confirmPasswordReset } from "@/modules/identity/password-email";
import { readPublicRegistrationContext } from "@/modules/identity/registration";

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

    const parsed = ResetPasswordRequestSchema.parse(data);

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("reset:ip", getClientIpAddress(request)),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const regCtx = await readPublicRegistrationContext();
    await confirmPasswordReset({
      rawToken: parsed.token,
      newPassword: parsed.password,
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    // 重置后不自动登录，顺带清理浏览器残留会话 Cookie
    const headers = new Headers();
    appendSetCookies(headers, [buildClearSessionCookieHeader(names.session)]);

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "auth.password.reset", noStore: true },
);
