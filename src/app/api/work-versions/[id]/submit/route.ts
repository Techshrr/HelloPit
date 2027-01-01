import { IdParamSchema } from "@/contracts/common";
import { SubmitWorkVersionRequestSchema } from "@/contracts/works";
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
import { submitWorkVersion } from "@/modules/works";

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
    const body = SubmitWorkVersionRequestSchema.parse(data);
    const actor = actorFromSession(session);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/work-versions/${id}/submit`,
      idemKey,
      requestPayload: body,
      handler: () =>
        submitWorkVersion({
          versionId: id,
          actor,
          rightsConfirmed: body.rightsConfirmed,
          expectedVersion: body.version,
          feedbackIds: body.feedbackIds,
          appUrl,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "work-versions.submit", noStore: true },
);
