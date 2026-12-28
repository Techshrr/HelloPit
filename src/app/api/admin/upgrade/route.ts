import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import { listReleases } from "@/modules/releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "site:upgrade" });
    const url = new URL(request.url);
    const rawPage = url.searchParams.get("page");
    const page = rawPage ? PageNumberSchema.parse(rawPage) : 1;
    const data = await listReleases({ actor, page });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.upgrade.list", noStore: true },
);
