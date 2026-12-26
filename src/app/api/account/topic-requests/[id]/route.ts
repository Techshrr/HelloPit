import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { withdrawTopicRequest } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await withdrawTopicRequest({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      topicRequestId: id,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.topic-requests.withdraw", noStore: true },
);
