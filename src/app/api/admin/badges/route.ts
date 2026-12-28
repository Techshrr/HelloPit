import { AdminCreateBadgeRequestSchema, AdminEntityListQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { createAdminBadge, listAdminBadges, requireAdminMfa } from "@/modules/admin";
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
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    const p = url.searchParams.get("page");
    if (p !== null) raw.page = p;
    const query = AdminEntityListQuerySchema.parse(raw);
    const data = await listAdminBadges({ actor, page: query.page });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.badges.list", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminCreateBadgeRequestSchema.parse(data);
    const result = await createAdminBadge({ actor, fields: parsed.fields, requestId });

    return apiOk(result, requestId, {
      status: 201,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "admin.badges.create", noStore: true },
);
