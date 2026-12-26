import { IdParamSchema } from "@/contracts/common";
import { RecommendCommentRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { setTopicRecommendation } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = RecommendCommentRequestSchema.parse(data);
    const ifMatch = request.headers.get("if-match");

    const result = await setTopicRecommendation({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      topicId: id,
      commentId: parsed.commentId,
      ifMatchHeader: ifMatch,
      requestId,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "topics.recommend", noStore: true },
);
