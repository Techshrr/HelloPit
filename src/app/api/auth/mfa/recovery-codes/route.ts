import { z } from "zod";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { regenerateRecoveryCodesForUser } from "@/modules/identity/account-security";
import { getAuthRateLimiter, getClientIpAddress } from "@/modules/identity/http-helpers";
import { buildHashKeyForRateLimit } from "@/modules/identity/local-auth";
import {
  csrfSubjectForSession,
  getAppUrl,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RegenerateRecoveryCodesRequestSchema = z.strictObject({
  totp: z.string().trim().regex(/^\d{6}$/, "验证码须为 6 位数字"),
});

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
      bucket: buildHashKeyForRateLimit("mfa_regen:user", auth.user.id),
      limit: 10,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("mfa_regen:ip", ip),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = RegenerateRecoveryCodesRequestSchema.parse(body);

    const receipt = await regenerateRecoveryCodesForUser({
      userId: auth.user.id,
      totp: parsed.totp,
      recentlyElevated: auth.recentlyElevated,
      sessionId: auth.session.id,
      requestId,
    });

    return apiOk(receipt, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.mfa.recovery_codes.regenerate", noStore: true },
);
