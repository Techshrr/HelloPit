import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import { disableMfaForUser } from "@/modules/identity/account-security";
import {
  csrfSubjectForSession,
  getAppUrl,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withApiHandler(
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

    await disableMfaForUser({
      userId: auth.user.id,
      recentlyElevated: auth.recentlyElevated,
      requestId,
    });

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true });
  },
  { routeName: "auth.mfa.delete", noStore: true },
);
