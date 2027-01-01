import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { startMfaRotationForUser } from "@/modules/identity/account-security";
import { getAuthRateLimiter, getClientIpAddress } from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import {
  csrfSubjectForSession,
  getAppUrl,
  hashBrowserId,
  readAuxCookie,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

    const rawSession = readSessionCookie(request, cookiePolicy);
    const auth = await authenticateSession(rawSession);
    if (!auth) {
      throw new AppError("UNAUTHORIZED", { message: "请先登录" });
    }

    validateOriginAndCsrf(request, {
      subject: csrfSubjectForSession(auth.session.id),
      appUrl,
      policy: cookiePolicy,
    });

    const limiter = getAuthRateLimiter();
    const ip = getClientIpAddress(request);
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("mfa_rotate:user", auth.user.id),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("mfa_rotate:ip", ip),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    const rotation = await startMfaRotationForUser({
      userId: auth.user.id,
      recentlyElevated: auth.recentlyElevated,
      browserHash: browserId ? hashBrowserId(browserId) : null,
    });

    return apiOk(rotation, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.mfa.rotate.start", noStore: true },
);
