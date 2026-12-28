import { SearchQuerySchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { searchTopics } from "@/modules/search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["q", "category", "tag", "author", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null && val !== "") {
        rawQuery[key] = val;
      }
    }

    const parsed = SearchQuerySchema.parse(rawQuery);
    const result = await searchTopics({
      q: parsed.q,
      category: parsed.category,
      tag: parsed.tag,
      author: parsed.author,
      page: parsed.page ?? 1,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: {
        "X-Robots-Tag": "noindex, follow",
      },
    });
  },
  { routeName: "search.topics", noStore: true },
);
