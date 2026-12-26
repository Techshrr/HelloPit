import { AuthChallengeRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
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
  getClientIpAddress,
  getCurrentSessionFromRequest,
  issueCsrfToken,
  parseRequestBody,
  readMfaCookie,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  buildHashKeyForRateLimit,
  completeLoginMfaChallenge,
} from "@/modules/identity/local-auth";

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

    // 支持从 HttpOnly of_mfa Cookie 读取挑战（OAuth/One Tap 跳转无 sessionStorage）
    const cookieChallenge = readMfaCookie(request, names);
    const mergedChallengeId =
      typeof data.challengeId === "string" && data.challengeId.trim()
        ? data.challengeId.trim()
        : cookieChallenge;
    if (!mergedChallengeId) {
      throw new AppError("TOKEN_EXPIRED", { message: "二步验证挑战不存在或已过期，请重新登录" });
    }

    const parsed = AuthChallengeRequestSchema.parse({
      ...data,
      challengeId: mergedChallengeId,
    });

    const limiter = getAuthRateLimiter();
    await limiter.assertAllowed({
      bucket: buildHashKeyForRateLimit("mfa:ip", getClientIpAddress(request)),
      limit: 20,
      windowSeconds: 15 * 60,
      isAuthWrite: true,
    });

    const result = await completeLoginMfaChallenge({
      challengeToken: parsed.challengeId,
      totp: parsed.totp,
      recoveryCode: parsed.recoveryCode,
      agentLabel: request.headers.get("user-agent"),
    });

    const { browserHash } = ensureBrowserId(request, names);
    const newCsrf = issueCsrfToken(
      {
        session: result.session.session,
        user: {
          id: result.session.session.userId,
          username: "",
          displayName: "",
          role: "user",
          status: "active",
          authEpoch: result.session.session.epoch,
          mfaEnabled: true,
        },
        recentlyElevated: false,
      },
      browserHash,
    );

    const headers = new Headers();
    appendSetCookies(headers, [
      buildSessionSetCookieHeader(result.session.rawToken, {
        policy: names.session,
        expiresAt: result.session.session.expiresAt,
      }),
      buildNamedSetCookieHeader({
        name: names.csrf,
        value: newCsrf,
        maxAgeSeconds: CSRF_COOKIE_MAX_AGE_SECONDS,
        secure: names.secure,
        httpOnly: true,
        sameSite: "lax",
      }),
      buildNamedClearCookieHeader({
        name: names.mfa,
        secure: names.secure,
      }),
    ]);

    return apiOk(
      {
        next: "done" as const,
        redirect: result.usedRecoveryCode ? "/settings/security" : "/",
      },
      requestId,
      { status: 200, noStore: true, headers },
    );
  },
  { routeName: "auth.challenge", noStore: true },
);
