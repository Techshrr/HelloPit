import { AdminCreateTagRequestSchema, AdminEntityListQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { createAdminTag, listAdminTags, requireAdminMfa } from "@/modules/admin";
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
    for (const k of ["status", "page"] as const) {
      const v = url.searchParams.get(k);
      if (v !== null) raw[k] = v;
    }
    const query = AdminEntityListQuerySchema.parse(raw);
    const data = await listAdminTags({ actor, status: query.status, page: query.page });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.tags.list", noStore: true },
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
    const parsed = AdminCreateTagRequestSchema.parse(data);
    const result = await createAdminTag({ actor, fields: parsed.fields, requestId });

    return apiOk(result, requestId, {
      status: 201,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "admin.tags.create", noStore: true },
);
