import { RankingsMeQuerySchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getMyRank } from "@/modules/rankings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["board", "period"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) raw[key] = val;
    }
    const query = RankingsMeQuerySchema.parse(raw);
    const data = await getMyRank({
      userId: session.user.id,
      board: query.board,
      period: query.period,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "rankings.me", noStore: true },
);
