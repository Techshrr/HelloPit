import { ChangeEmailRequestSchema } from "@/contracts/auth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { requestEmailChange } from "@/modules/identity/password-email";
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

    const parsed = ChangeEmailRequestSchema.parse(data);
    const regCtx = await readPublicRegistrationContext();
    const result = await requestEmailChange({
      session,
      newEmail: parsed.email,
      siteName: regCtx.siteName,
      contactEmail: regCtx.contactEmail,
      appUrl,
      timezone: regCtx.timezone,
    });

    return apiOk(result, requestId, { status: 202, noStore: true });
  },
  { routeName: "auth.email.change", noStore: true },
);
