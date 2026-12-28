import { DecimalIdSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { cancelPrivacyJobForUser } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, {
      appUrl,
      requireRecentElevation: true,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await cancelPrivacyJobForUser({
      jobId: id,
      userId: session.user.id,
      requestId,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.jobs.cancel", noStore: true },
);
