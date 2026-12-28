import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa, revokeAdminInvite } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await revokeAdminInvite({ actor, inviteId: id, requestId });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.invites.revoke", noStore: true },
);
