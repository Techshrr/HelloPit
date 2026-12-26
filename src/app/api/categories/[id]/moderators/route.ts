import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listCategoryModerators } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (_request, { requestId, params }) => {
    const { id } = IdParamSchema.parse(params);
    const result = await listCategoryModerators(id);
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "categories.moderators.list" },
);
