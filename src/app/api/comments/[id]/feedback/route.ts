import { IdParamSchema } from "@/contracts/common";
import { WorkFeedbackRequestSchema } from "@/contracts/works";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { actorFromSession } from "@/modules/admin/guard";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { decideWorkFeedback } from "@/modules/works";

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
    const body = WorkFeedbackRequestSchema.parse(data);
    const actor = actorFromSession(session);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/comments/${id}/feedback`,
      idemKey,
      requestPayload: body,
      handler: () =>
        decideWorkFeedback({
          commentId: id,
          actor,
          state: body.state,
          note: body.note,
          originVersionId: body.originVersionId ?? null,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "comments.feedback.decide", noStore: true },
);
