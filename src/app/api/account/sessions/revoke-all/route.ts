import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { revokeAllOwnSessions } from "@/modules/account";
import {
  authenticateSession,
  buildClearSessionCookieHeader,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import {
  buildClearOpaqueCookieHeader,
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

    await revokeAllOwnSessions({
      userId: auth.user.id,
      recentlyElevated: auth.recentlyElevated,
    });

    const headers = new Headers();
    headers.append("Set-Cookie", buildClearSessionCookieHeader(cookiePolicy));
    headers.append("Set-Cookie", buildClearOpaqueCookieHeader("csrf", cookiePolicy));

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "account.sessions.revoke_all", noStore: true },
);
