import { GrowthVisibilityRequestSchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { updateGrowthVisibility } from "@/modules/growth";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = GrowthVisibilityRequestSchema.parse(data);
    const result = await updateGrowthVisibility(session.user.id, parsed);
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "growth.visibility.update", noStore: true },
);
