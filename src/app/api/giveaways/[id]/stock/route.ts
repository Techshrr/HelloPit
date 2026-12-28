import { IdParamSchema } from "@/contracts/common";
import { AddGiveawayStockRequestSchema } from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community/idempotency";
import { addGiveawayStock } from "@/modules/giveaway-ops";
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
    const parsed = AddGiveawayStockRequestSchema.parse(data);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/giveaways/${id}/stock`,
      idemKey,
      // 幂等哈希不保存明文数组到 result_ref，仅记录个数与摘要避免泄漏
      requestPayload: { count: parsed.codes.length },
      statusCode: 200,
      handler: async () => {
        await addGiveawayStock({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          giveawayId: id,
          codes: parsed.codes,
          requestId,
        });
        return { ok: true };
      },
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "giveaways.stock.add", noStore: true },
);
