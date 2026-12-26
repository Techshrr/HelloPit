import { SessionsQuerySchema } from "@/contracts/auth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listUserActiveSessions } from "@/modules/account";
import {
  authenticateSession,
  readSessionCookie,
  resolveSessionCookiePolicy,
} from "@/modules/identity";
import {
  CSRF_COOKIE_TTL_SECONDS,
  buildOpaqueCookieHeader,
  csrfSubjectForSession,
  getAppUrl,
  issueBoundCsrfToken,
} from "@/modules/identity/oauth-common";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = getAppUrl(request);
    const cookiePolicy = resolveSessionCookiePolicy({ appUrl });

    const rawSession = readSessionCookie(request, cookiePolicy);
    const auth = await authenticateSession(rawSession);
    if (!auth) {
      throw new AppError("UNAUTHORIZED", { message: "请先登录" });
    }

    const reqUrl = new URL(request.url);
    const parsedQuery = SessionsQuerySchema.parse({
      page: reqUrl.searchParams.get("page") ?? undefined,
    });

    const data = await listUserActiveSessions({
      userId: auth.user.id,
      currentSessionId: auth.session.id,
      page: parsedQuery.page,
    });

    const csrf = issueBoundCsrfToken(csrfSubjectForSession(auth.session.id));
    const headers = new Headers({
      "X-CSRF-Token": csrf,
    });
    headers.append(
      "Set-Cookie",
      buildOpaqueCookieHeader({
        kind: "csrf",
        value: csrf,
        maxAgeSeconds: CSRF_COOKIE_TTL_SECONDS,
        policy: cookiePolicy,
      }),
    );

    return apiOk(data, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "account.sessions.list", noStore: true },
);
