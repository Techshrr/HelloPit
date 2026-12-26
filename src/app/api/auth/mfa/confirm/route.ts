import { MfaConfirmRequestSchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { finishMfaEnrollmentForUser } from "@/modules/identity/account-security";
import {
  csrfSubjectForSession,
  getAppUrl,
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = MfaConfirmRequestSchema.parse(body);

    const receipt = await finishMfaEnrollmentForUser({
      userId: auth.user.id,
      challengeId: parsed.challengeId,
      totp: parsed.totp,
      recentlyElevated: auth.recentlyElevated,
      requestId,
    });

    return apiOk(receipt, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.mfa.confirm", noStore: true },
);
