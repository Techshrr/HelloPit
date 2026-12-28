import { AdminPrivacyQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import { listPrivacyJobsForAdmin } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    await requireAdminMfa(request, { action: "admin:access" });
    const url = new URL(request.url);
    const query = AdminPrivacyQuerySchema.parse({
      status: url.searchParams.get("status") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
    });
    const result = await listPrivacyJobsForAdmin(query);
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.privacy.list", noStore: true },
);
