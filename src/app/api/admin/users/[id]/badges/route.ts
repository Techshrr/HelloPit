import { IdParamSchema } from "@/contracts/common";
import { AdminUserBadgeRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa, updateAdminUserBadge } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const { session, actor } = await requireAdminMfa(request, {
      action: "user:manage",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminUserBadgeRequestSchema.parse(data);

    const result = await updateAdminUserBadge({
      actor,
      userId: id,
      badgeId: parsed.badgeId,
      enabled: parsed.enabled,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.users.badges", noStore: true },
);
