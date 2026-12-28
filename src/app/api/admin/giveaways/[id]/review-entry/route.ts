import { IdParamSchema } from "@/contracts/common";
import { ReviewGiveawayEntryRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community/idempotency";
import { reviewGiveawayEntryByCase } from "@/modules/giveaway-ops";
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
    const session = await requireAuthenticatedSession(request, {
      appUrl,
      requireRecentElevation: true,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = ReviewGiveawayEntryRequestSchema.parse(data);
    const ifMatch = request.headers.get("if-match");

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/admin/giveaways/${id}/review-entry`,
      idemKey,
      requestPayload: parsed,
      statusCode: 200,
      handler: () =>
        reviewGiveawayEntryByCase({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          giveawayId: id,
          caseId: parsed.caseId,
          decision: parsed.decision,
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
  { routeName: "admin.giveaways.review-entry", noStore: true },
);
