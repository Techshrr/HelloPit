import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildClearSessionCookieHeader } from "@/modules/identity/cookies";
import {
  appendSetCookies,
  assertWriteRequestSecurity,
  buildNamedClearCookieHeader,
  getCurrentSessionFromRequest,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { revokeSession } from "@/modules/identity/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await getCurrentSessionFromRequest(request, appUrl);

    let formCsrf: string | null = null;
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("json") || contentType.includes("form")) {
      try {
        const { data } = await parseRequestBody(request);
        formCsrf = typeof data.csrf === "string" ? data.csrf : null;
      } catch {
        // 允许空体 POST 退出
      }
    }

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    if (session) {
      await revokeSession(session.session.id, session.user.id);
    }

    const headers = new Headers();
    appendSetCookies(headers, [
      buildClearSessionCookieHeader(names.session),
      buildNamedClearCookieHeader({ name: names.csrf, secure: names.secure }),
      buildNamedClearCookieHeader({ name: names.pending, secure: names.secure }),
    ]);

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "auth.logout", noStore: true },
);
