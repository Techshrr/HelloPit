import { DecimalIdSchema, PageNumberSchema } from "@/contracts/common";
import { GiveawayStateSchema } from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { listAdminGiveaways } from "@/modules/giveaway-ops";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const stateRaw = url.searchParams.get("state");
    const ownerRaw = url.searchParams.get("ownerId");
    const pageRaw = url.searchParams.get("page") ?? "1";

    const state = stateRaw ? GiveawayStateSchema.parse(stateRaw) : undefined;
    const ownerId = ownerRaw ? DecimalIdSchema.parse(ownerRaw) : undefined;
    const page = PageNumberSchema.parse(pageRaw);

    const data = await listAdminGiveaways({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      state,
      ownerId,
      page,
    });

    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.giveaways.list", noStore: true },
);
