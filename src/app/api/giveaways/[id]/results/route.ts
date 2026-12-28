import { IdParamSchema, PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getPublicGiveawayResultsPaged } from "@/modules/giveaway-ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const { id } = IdParamSchema.parse(params);
    const url = new URL(request.url);
    const pageRaw = url.searchParams.get("page") ?? "1";
    const page = PageNumberSchema.parse(pageRaw);

    const result = await getPublicGiveawayResultsPaged({
      giveawayId: id,
      page,
    });

    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "giveaways.results" },
);
