import { IdParamSchema } from "@/contracts/common";
import { CreateTopicRequestBodySchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createTopicRequest } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = CreateTopicRequestBodySchema.parse(data);

    const result = await createTopicRequest({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      topicId: id,
      kind: parsed.kind,
      targetCategoryId: parsed.targetCategoryId,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "topics.requests.create", noStore: true },
);
