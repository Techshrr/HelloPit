import { LinkStatsQuerySchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import { getLinkStats } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    await requireAdminMfa(request, { action: "admin:access" });
    const url = new URL(request.url);
    const today = new Date().toISOString().slice(0, 10);
    const thirtyDaysAgo = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const query = LinkStatsQuerySchema.parse({
      from: url.searchParams.get("from") ?? thirtyDaysAgo,
      to: url.searchParams.get("to") ?? today,
    });
    const items = await getLinkStats(query);
    return apiOk({ items, from: query.from, to: query.to }, requestId, {
      status: 200,
      noStore: true,
    });
  },
  { routeName: "admin.links.stats", noStore: true },
);
