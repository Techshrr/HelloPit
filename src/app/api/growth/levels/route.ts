import { apiOk, withApiHandler } from "@/lib/http/response";
import { getPublicLevelsList } from "@/modules/growth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (_request, { requestId }) => {
    const data = await getPublicLevelsList();
    return apiOk(data, requestId, { status: 200 });
  },
  { routeName: "growth.levels" },
);
