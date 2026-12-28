import { AdminCreateAnnouncementRequestSchema, AdminEntityListQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { createAdminAnnouncement, listAdminAnnouncements, requireAdminMfa } from "@/modules/admin";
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
    const data = await listAdminAnnouncements({ actor, status: query.status, page: query.page });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.announcements.list", noStore: true },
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
    const parsed = AdminCreateAnnouncementRequestSchema.parse(data);
    const result = await createAdminAnnouncement({ actor, fields: parsed.fields, requestId });

    return apiOk(result, requestId, {
      status: 201,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "admin.announcements.create", noStore: true },
);
