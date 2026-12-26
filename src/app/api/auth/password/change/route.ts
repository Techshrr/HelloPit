import { ChangePasswordRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { buildClearSessionCookieHeader } from "@/modules/identity/cookies";
import {
  appendSetCookies,
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { changeOrSetupPassword } from "@/modules/identity/password-email";
import { readPublicRegistrationContext } from "@/modules/identity/registration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, {
      requireRecentElevation: true,
      appUrl,
    });
    const { data } = await parseRequestBody(request);
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const parsed = ChangePasswordRequestSchema.parse(data);
    const regCtx = await readPublicRegistrationContext();

    await changeOrSetupPassword({
      session,
      newPassword: parsed.password,
      setupToken: parsed.token,
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    const headers = new Headers();
    appendSetCookies(headers, [buildClearSessionCookieHeader(names.session)]);

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true, headers });
  },
  { routeName: "auth.password.change", noStore: true },
);
