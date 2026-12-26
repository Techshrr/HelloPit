import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { startMfaEnrollmentForUser } from "@/modules/identity/account-security";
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

    const browserId = readAuxCookie(request, "browser", cookiePolicy);
    const enrollment = await startMfaEnrollmentForUser({
      userId: auth.user.id,
      recentlyElevated: auth.recentlyElevated,
      browserHash: browserId ? hashBrowserId(browserId) : null,
    });

    return apiOk(enrollment, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.mfa.enroll", noStore: true },
);
