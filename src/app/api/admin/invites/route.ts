import { AdminCreateInvitesRequestSchema, AdminInvitesQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { createAdminInvitesBatch, listAdminInvites, requireAdminMfa } from "@/modules/admin";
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
    for (const k of ["page", "status"] as const) {
      const v = url.searchParams.get(k);
      if (v !== null) raw[k] = v;
    }
    const query = AdminInvitesQuerySchema.parse(raw);
    const data = await listAdminInvites({ actor, status: query.status, page: query.page });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.invites.list", noStore: true },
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
    const parsed = AdminCreateInvitesRequestSchema.parse(data);

    const result = await createAdminInvitesBatch({
      actor,
      count: parsed.count,
      maxUses: parsed.maxUses,
      expiresAt: parsed.expiresAt,
      email: parsed.email,
      appUrl,
      requestId,
    });

    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "admin.invites.create", noStore: true },
);
