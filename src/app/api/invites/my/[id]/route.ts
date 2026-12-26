import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { revokeMyInvite } from "@/modules/invites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({
      request,
      names,
      session,
      appUrl,
    });

    const { id } = IdParamSchema.parse(params);
    await revokeMyInvite({
      userId: session.user.id,
      inviteId: id,
    });

    return apiOk({ ok: true }, requestId, { status: 200, noStore: true });
  },
  { routeName: "invites.my.revoke", noStore: true },
);
