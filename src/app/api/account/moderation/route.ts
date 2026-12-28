import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { listMyModerationAppointments } from "@/modules/moderators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const result = await listMyModerationAppointments(session.user.id);
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.moderation.list", noStore: true },
);
