import { AdminUpgradeReleaseRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { rollbackReleaseUpgrade } from "@/modules/releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:upgrade",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminUpgradeReleaseRequestSchema.parse(data);
    const result = await rollbackReleaseUpgrade({
      actor,
      requestId,
      releaseId: parsed.releaseId,
      reason: parsed.reason,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.upgrade.rollback", noStore: true },
);
