import { IntegrationServiceParamsSchema } from "@/contracts/console";
import { UpdateIntegrationRequestSchema } from "@/contracts/settings";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getIntegrationStatus, requireAdminMfa, updateIntegrationConfig } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const { service } = IntegrationServiceParamsSchema.parse(params);
    const { actor } = await requireAdminMfa(request, {
      action: "site:upgrade",
      requireRecentElevation: true,
    });
    const data = await getIntegrationStatus({ actor, service });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.integrations.get", noStore: true },
);

export const PUT = withApiHandler(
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

    const { data } = await parseRequestBody(request);
    const parsed = UpdateIntegrationRequestSchema.parse(data);

    const result = await updateIntegrationConfig({
      actor,
      service,
      fields: parsed.fields as Record<string, unknown>,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.integrations.update", noStore: true },
);
