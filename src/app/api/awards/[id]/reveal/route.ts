import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireIdempotencyKey } from "@/modules/community/idempotency";
import { revealAwardCode } from "@/modules/giveaway-ops";
import {
  assertWriteRequestSecurity,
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
    // 遵循 OpenAPI 要求携带 Idempotency-Key，但不把明文兑换码写入 idempotency 表
    requireIdempotencyKey(request);

    const secret = await revealAwardCode({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      awardId: id,
      requestId,
    });

    return apiOk(secret, requestId, { status: 200, noStore: true });
  },
  { routeName: "awards.reveal", noStore: true },
);
