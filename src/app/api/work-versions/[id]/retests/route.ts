import { IdParamSchema } from "@/contracts/common";
import { WorkRetestRequestSchema } from "@/contracts/works";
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
import { submitWorkVersionRetest } from "@/modules/works";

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
    const body = WorkRetestRequestSchema.parse(data);
    const actor = actorFromSession(session);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/work-versions/${id}/retests`,
      idemKey,
      requestPayload: body,
      handler: () =>
        submitWorkVersionRetest({
          versionId: id,
          feedbackId: body.feedbackId,
          actor,
          result: body.result,
          note: body.note,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "work-versions.retests.create", noStore: true },
);
