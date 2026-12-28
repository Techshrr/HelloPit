import { LinkReportsQuerySchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import { listLinkReports } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    // 严格对齐契约 endpoints.csv:194（权限 A：仅管理员/所有者）
    await requireAdminMfa(request, { action: "site:settings" });
    const url = new URL(request.url);
    const query = LinkReportsQuerySchema.parse({
      page: url.searchParams.get("page") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    const result = await listLinkReports({
      page: query.page,
      status: query.status,
      scopedCategoryIds: null,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.links.reports", noStore: true },
);
