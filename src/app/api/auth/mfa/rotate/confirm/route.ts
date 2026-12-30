import { MfaConfirmRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  buildClearSessionCookieHeader,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { confirmMfaRotationForUser } from "@/modules/identity/account-security";
import { getAuthRateLimiter, getClientIpAddress } from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import {
  buildClearOpaqueCookieHeader,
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
      bucket: buildHashKeyForRateLimit("mfa_rotate_confirm:user", auth.user.id),
      limit: 15,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("mfa_rotate_confirm:ip", ip),
      limit: 30,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = MfaConfirmRequestSchema.parse(body);

    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    const receipt = await confirmMfaRotationForUser({
      userId: auth.user.id,
      challengeId: parsed.challengeId,
      totp: parsed.totp,
      recentlyElevated: auth.recentlyElevated,
      browserHash: browserId ? hashBrowserId(browserId) : null,
      requestId,
    });

    // 全端会话已撤销并递增 auth_epoch，同步清理浏览器会话 Cookie
    const headers = new Headers();
    headers.append("Set-Cookie", buildClearSessionCookieHeader(cookiePolicy));
    headers.append("Set-Cookie", buildClearOpaqueCookieHeader("csrf", cookiePolicy));

    return apiOk(receipt, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "auth.mfa.rotate.confirm", noStore: true },
);
