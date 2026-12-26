import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getCurrentSessionFromRequest, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getTopicActions } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const actor = session
      ? {
          id: session.user.id,
          role: session.user.role,
          status: session.user.status,
          mfaEnabled: session.user.mfaEnabled,
          recentlyElevated: session.recentlyElevated,
        }
      : { id: null, role: "guest" as const };

    const result = await getTopicActions({ actor, topicId: id });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "topics.actions", noStore: true },
);
