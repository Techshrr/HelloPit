import { LegalParamsSchema, LegalQuerySchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getPublicLegalDocument } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler<{ slug: string }>(
  async (request, { requestId, params }) => {
    const parsedParams = LegalParamsSchema.parse(params);
    const url = new URL(request.url);
    const query = LegalQuerySchema.parse({
      locale: url.searchParams.get("locale") ?? undefined,
      revision: url.searchParams.get("revision") ?? undefined,
    });
    const result = await getPublicLegalDocument({
      slug: parsedParams.slug,
      locale: query.locale ?? "zh-CN",
      revision: query.revision,
    });
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "legal.get" },
);
