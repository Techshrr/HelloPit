import { UpdateGrowthRulesRequestSchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminGrowthConfig, requireAdminMfa, updateAdminGrowthRules } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "site:settings" });
    const data = await getAdminGrowthConfig({ actor });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.growth.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = UpdateGrowthRulesRequestSchema.parse(data);

    const result = await updateAdminGrowthRules({
      actor,
      mode: parsed.mode,
      fields: parsed.fields,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.growth.update", noStore: true },
);
