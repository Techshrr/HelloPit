import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getCaseDetail } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const { id } = IdParamSchema.parse(params);

    const result = await getCaseDetail({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      caseId: id,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.cases.detail", noStore: true },
);
