import { CreateMyInviteRequestSchema } from "@/contracts/account";
import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { readPublicRegistrationContext } from "@/modules/identity/registration";
import { createPersonalInvite, listMyInvites } from "@/modules/invites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? 1);
    const regCtx = await readPublicRegistrationContext();

    const list = await listMyInvites({
      userId: session.user.id,
      page,
      timezone: regCtx.timezone,
    });

    return apiOk(list, requestId, { status: 200, noStore: true });
  },
  { routeName: "invites.my.list", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    let data: Record<string, unknown> = {};
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("json") || contentType.includes("form")) {
      const parsedBody = await parseRequestBody(request);
      data = parsedBody.data;
    }
    const formCsrf = typeof data.csrf === "string" ? data.csrf : null;
    if ("csrf" in data) delete data.csrf;

    assertWriteRequestSecurity({
      request,
      names,
      session,
      formCsrfToken: formCsrf,
      appUrl,
    });

    const parsed = CreateMyInviteRequestSchema.parse(data);
    const regCtx = await readPublicRegistrationContext();

    const created = await createPersonalInvite({
      userId: session.user.id,
      email: parsed.email,
      timezone: regCtx.timezone,
      siteName: regCtx.siteName,
      appUrl,
      contactEmail: regCtx.contactEmail,
    });

    return apiOk(created, requestId, { status: 201, noStore: true });
  },
  { routeName: "invites.my.create", noStore: true },
);
