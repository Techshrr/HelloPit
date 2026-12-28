import { IdParamSchema, PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listGiveawaySnapshots } from "@/modules/giveaway-ops";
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
    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? "1");

    const data = await listGiveawaySnapshots({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      giveawayId: id,
      page,
    });

    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.giveaways.snapshots", noStore: true },
);
