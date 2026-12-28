import { IdParamSchema } from "@/contracts/common";
import { AdminUpdateCategoryRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { parseOptionalIfMatch, requireAdminMfa, updateAdminCategory } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PATCH = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const expectedVersion = parseOptionalIfMatch(request.headers.get("if-match"));
    const { data } = await parseRequestBody(request);
    const parsed = AdminUpdateCategoryRequestSchema.parse(data);

    const result = await updateAdminCategory({
      actor,
      id,
      fields: parsed.fields,
      reason: parsed.reason,
      expectedVersion,
      requestId,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "admin.categories.update", noStore: true },
);
