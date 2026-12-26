import { IdParamSchema } from "@/contracts/common";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { revokeOwnSession } from "@/modules/account";
import {
  authenticateSession,
  buildClearSessionCookieHeader,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import {
  csrfSubjectForSession,
  getAppUrl,
  validateOriginAndCsrf,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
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

    const { id } = IdParamSchema.parse(params);
    await revokeOwnSession({
      userId: auth.user.id,
      targetSessionId: id,
    });

    const headers = new Headers();
    if (id === auth.session.id) {
      headers.append("Set-Cookie", buildClearSessionCookieHeader(cookiePolicy));
    }

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "account.sessions.revoke", noStore: true },
);
