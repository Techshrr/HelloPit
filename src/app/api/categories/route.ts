import { apiOk, withApiHandler } from "@/lib/http/response";
import { listActiveCategories } from "@/modules/community";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (_request, { requestId }) => {
    const result = await listActiveCategories();
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "categories.list" },
);
