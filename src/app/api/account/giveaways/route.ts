import { AccountGiveawaysQuerySchema } from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { parsePageParam, parsePageSizeParam } from "@/lib/pagination";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { listAccountGiveaways } from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    const rawTab = url.searchParams.get("tab");
    if (rawTab !== null) {
      // 兼容 entries 与 entered 两种页签命名
      rawQuery.tab = rawTab === "entries" ? "entered" : rawTab;
    }
    const rawPage = url.searchParams.get("page");
    if (rawPage !== null) {
      rawQuery.page = String(parsePageParam(rawPage, 1));
    }
    const query = AccountGiveawaysQuerySchema.parse(rawQuery);
    const pageSize = parsePageSizeParam(url.searchParams.get("pageSize"), 20, 100);
    const stateFilter = url.searchParams.get("state")?.trim() || undefined;

    const result = await listAccountGiveaways({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      tab: query.tab ?? "entered",
      state: stateFilter,
      page: query.page ?? 1,
      pageSize,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.giveaways.list", noStore: true },
);
