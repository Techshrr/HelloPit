import { AdminJobsQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listAdminJobs, requireAdminMfa } from "@/modules/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "audit:read" });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const k of ["status", "page"] as const) {
      const v = url.searchParams.get(k);
      if (v !== null) raw[k] = v;
    }
    const query = AdminJobsQuerySchema.parse(raw);
    const data = await listAdminJobs({
      actor,
      status: query.status,
      page: query.page,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.jobs.list", noStore: true },
);
