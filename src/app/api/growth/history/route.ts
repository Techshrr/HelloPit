import { GrowthHistoryQuerySchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getGrowthHistory } from "@/modules/growth";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    const page = url.searchParams.get("page");
    const kind = url.searchParams.get("kind");
    if (page !== null) raw.page = page;
    if (kind !== null) raw.kind = kind;
    const query = GrowthHistoryQuerySchema.parse(raw);
    const data = await getGrowthHistory(session.user.id, {
      page: query.page,
      kind: query.kind,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "growth.history", noStore: true },
);
