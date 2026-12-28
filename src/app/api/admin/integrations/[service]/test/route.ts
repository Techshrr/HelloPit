import { IntegrationServiceParamsSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa, testIntegrationConnection } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { service } = IntegrationServiceParamsSchema.parse(params);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:upgrade",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await testIntegrationConnection({
      actor,
      service,
      appUrl,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.integrations.test", noStore: true },
);
