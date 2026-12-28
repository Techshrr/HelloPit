import { AdminAuditQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listAuditLogs, requireAdminMfa } from "@/modules/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "audit:read" });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const k of ["target", "actor", "page"] as const) {
      const v = url.searchParams.get(k);
      if (v !== null) raw[k] = v;
    }
    const query = AdminAuditQuerySchema.parse(raw);
    const data = await listAuditLogs({
      actor,
      target: query.target,
      actorFilter: query.actor,
      page: query.page,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.audit.list", noStore: true },
);
