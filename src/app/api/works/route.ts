import { WorksListQuerySchema } from "@/contracts/works";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listPublicWorks } from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["kind", "delivery", "runnable", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null && val !== "") {
        rawQuery[key] = val;
      }
    }

    const query = WorksListQuerySchema.parse(rawQuery);
    const rawPageSize = url.searchParams.get("pageSize");
    const parsedPageSize = rawPageSize ? Number.parseInt(rawPageSize, 10) : undefined;
    const pageSize =
      parsedPageSize && Number.isInteger(parsedPageSize) && parsedPageSize >= 1 && parsedPageSize <= 50
        ? parsedPageSize
        : 20;

    const result = await listPublicWorks({
      kind: query.kind,
      delivery: query.delivery,
      runnable: query.runnable === "1",
      page: query.page ?? 1,
      pageSize,
    });

    return apiOk(result, requestId, { noStore: true });
  },
  { routeName: "works.list", noStore: true },
);
