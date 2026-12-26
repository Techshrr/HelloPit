import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listMyDrafts } from "@/modules/community";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const pageRaw = url.searchParams.get("page");
    const page = pageRaw ? PageNumberSchema.parse(pageRaw) : 1;

    const result = await listMyDrafts({ userId: session.user.id, page });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "drafts.list", noStore: true },
);
