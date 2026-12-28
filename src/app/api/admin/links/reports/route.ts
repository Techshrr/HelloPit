import { LinkReportsQuerySchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getActiveModeratorCategoryIds, requireAdminMfa } from "@/modules/admin";
import { listLinkReports } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { session } = await requireAdminMfa(request, { action: "mod:access" });
    const url = new URL(request.url);
    const query = LinkReportsQuerySchema.parse({
      page: url.searchParams.get("page") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    const isAdmin = session.user.role === "admin" || session.user.role === "owner";
    const scopedCategoryIds = isAdmin
      ? null
      : await getActiveModeratorCategoryIds(session.user.id);
    const result = await listLinkReports({
      page: query.page,
      status: query.status,
      scopedCategoryIds,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.links.reports", noStore: true },
);
