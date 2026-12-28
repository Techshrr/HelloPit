import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminUserDetail, requireAdminMfa } from "@/modules/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const { id } = IdParamSchema.parse(params);
    const { actor } = await requireAdminMfa(request, { action: "user:manage" });
    const data = await getAdminUserDetail({ actor, userId: id });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.users.detail", noStore: true },
);
