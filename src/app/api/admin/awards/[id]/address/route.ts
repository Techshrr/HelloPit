import { z } from "zod";
import { IdParamSchema, ReasonTextSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireIdempotencyKey } from "@/modules/community/idempotency";
import { viewAwardShippingAddress } from "@/modules/giveaway-ops";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ViewAddressBodySchema = z.strictObject({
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
    // 不把解密后的收件地址明文持久化到 idempotency 表
    requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = ViewAddressBodySchema.parse(data);

    const result = await viewAwardShippingAddress({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      awardId: id,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.awards.address", noStore: true },
);
