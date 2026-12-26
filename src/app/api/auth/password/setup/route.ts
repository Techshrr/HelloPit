import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { requestPasswordSetup } from "@/modules/identity/password-email";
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

    let formCsrf: string | null = null;
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("json") || contentType.includes("form")) {
      const { data } = await parseRequestBody(request);
      formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    }

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const regCtx = await readPublicRegistrationContext();
    const result = await requestPasswordSetup({
      session,
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    return apiOk(result, requestId, { status: 202, noStore: true });
  },
  { routeName: "auth.password.setup", noStore: true },
);
