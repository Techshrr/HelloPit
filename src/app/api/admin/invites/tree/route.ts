import { AdminInviteTreeQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminInviteTree, requireAdminMfa } from "@/modules/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "site:settings" });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const k of ["userId", "page"] as const) {
      const v = url.searchParams.get(k);
      if (v !== null) raw[k] = v;
    }
    const query = AdminInviteTreeQuerySchema.parse(raw);
    const data = await getAdminInviteTree({
      actor,
      userId: query.userId,
      page: query.page,
    });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.invites.tree", noStore: true },
);
