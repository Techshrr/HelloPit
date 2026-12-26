import { IdParamSchema } from "@/contracts/common";
import { AcceptAnswerRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  acceptTopicAnswer,
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = AcceptAnswerRequestSchema.parse(data);
    const ifMatch = request.headers.get("if-match");

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/topics/${id}/accept`,
      idemKey,
      requestPayload: { ...parsed, ifMatch },
      handler: () =>
        acceptTopicAnswer({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          topicId: id,
          commentId: parsed.commentId,
          reason: parsed.reason,
          ifMatchHeader: ifMatch,
          requestId,
        }),
    });

    return apiOk(idem.data, requestId, {
      status: idem.statusCode,
      noStore: true,
      headers: { ETag: `"${idem.data.version}"` },
    });
  },
  { routeName: "topics.accept", noStore: true },
);
