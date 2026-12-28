import { IdParamSchema } from "@/contracts/common";
import { UpdateModeratorRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { updateModeratorScope } from "@/modules/moderators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PATCH = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl, requireRecentElevation: true });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const { id } = IdParamSchema.parse(params);
    const { data } = await parseRequestBody(request);
    const parsed = UpdateModeratorRequestSchema.parse(data);

    const result = await updateModeratorScope({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      scopeId: id,
      action: parsed.action,
      permissions: parsed.permissions,
      endsAt: parsed.endsAt,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.moderators.update", noStore: true },
);
