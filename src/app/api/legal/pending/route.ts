import { apiOk, withApiHandler } from "@/lib/http/response";
import { getCurrentSessionFromRequest, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getPendingMandatoryConsents } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    if (!session) {
      return apiOk({ pending: [] }, requestId, { status: 200, noStore: true });
    }
    const pending = await getPendingMandatoryConsents(session.user.id);
    return apiOk({ pending }, requestId, { status: 200, noStore: true });
  },
  { routeName: "legal.pending", noStore: true },
);
