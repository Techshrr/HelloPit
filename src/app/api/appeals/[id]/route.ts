import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getMyAppealById } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const { id } = IdParamSchema.parse(params);
    const result = await getMyAppealById({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      appealId: id,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "appeals.detail_own", noStore: true },
);
