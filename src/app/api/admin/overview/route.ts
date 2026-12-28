import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminOverview, requireAdminMfa } from "@/modules/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "mod:access" });
    const data = await getAdminOverview({ actor });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.overview", noStore: true },
);
