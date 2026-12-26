import { WaitlistRequestSchema } from "@/contracts/account";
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
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { submitWaitlistRequest } from "@/modules/invites";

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

    const parsed = WaitlistRequestSchema.parse(data);

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("waitlist:ip", getClientIpAddress(request)),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("waitlist:email", parsed.email),
      limit: 3,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const regCtx = await readPublicRegistrationContext();
    const result = await submitWaitlistRequest({
      email: parsed.email,
      reason: parsed.reason,
      browserHash: getBrowserHash(request, names),
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    return apiOk(result, requestId, { status: 202, noStore: true });
  },
  { routeName: "invites.waitlist", noStore: true },
);
