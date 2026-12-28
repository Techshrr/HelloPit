import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listPublicRulings } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? 1);
    const result = await listPublicRulings({ page });
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "rulings.list" },
);
