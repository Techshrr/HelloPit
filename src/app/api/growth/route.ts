import { apiOk, withApiHandler } from "@/lib/http/response";
import { getGrowthOverview } from "@/modules/growth";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const data = await getGrowthOverview(session.user.id);
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "growth.overview", noStore: true },
);
