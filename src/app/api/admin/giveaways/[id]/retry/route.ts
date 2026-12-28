import { z } from "zod";
import { IdParamSchema, ReasonTextSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community/idempotency";
import { retryFailedGiveawayJob } from "@/modules/giveaway-ops";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RetryGiveawayBodySchema = z.strictObject({
  reason: ReasonTextSchema,
});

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
    const parsed = RetryGiveawayBodySchema.parse(data);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/admin/giveaways/${id}/retry`,
      idemKey,
      requestPayload: parsed,
      statusCode: 200,
      handler: () =>
        retryFailedGiveawayJob({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          giveawayId: id,
          reason: parsed.reason,
          requestId,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "admin.giveaways.retry", noStore: true },
);
