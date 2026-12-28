import { AdminModerationActionRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { executeModerationAction } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminModerationActionRequestSchema.parse(data);

    const result = await executeModerationAction({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      action: parsed.action,
      ids: parsed.ids,
      versions: parsed.versions,
      reason: parsed.reason,
      targetType: parsed.params?.targetType,
      until: parsed.params?.until,
      targetCategoryId: parsed.params?.categoryId,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.moderation.action", noStore: true },
);
