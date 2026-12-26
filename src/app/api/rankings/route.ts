import { RankingsQuerySchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getPublicRankings } from "@/modules/rankings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["board", "period", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) raw[key] = val;
    }
    const query = RankingsQuerySchema.parse(raw);
    const data = await getPublicRankings({
      board: query.board,
      period: query.period,
      page: query.page,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "rankings.list", noStore: true },
);
