import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminGiveawayDetail } from "@/modules/giveaway-ops";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const data = await getAdminGiveawayDetail({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      giveawayId: id,
    });

    return apiOk(data, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${data.version}"` },
    });
  },
  { routeName: "admin.giveaways.detail", noStore: true },
);
