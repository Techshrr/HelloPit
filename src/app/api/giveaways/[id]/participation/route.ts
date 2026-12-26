import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getMyGiveawayParticipation } from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const result = await getMyGiveawayParticipation({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      giveawayId: id,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "giveaways.participation", noStore: true },
);
