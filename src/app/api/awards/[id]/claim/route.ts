import { IdParamSchema } from "@/contracts/common";
import { ClaimAwardRequestSchema } from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community/idempotency";
import { claimAward } from "@/modules/giveaway-ops";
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

    // 兼容空请求体（徽章/数字码领奖无需提交地址）
    let parsedAddress: ReturnType<typeof ClaimAwardRequestSchema.parse>["address"];
    const contentLength = request.headers.get("content-length");
    if (contentLength !== "0") {
      const text = await request.clone().text();
      if (text.trim().length > 0) {
        const { data } = await parseRequestBody(request);
        parsedAddress = ClaimAwardRequestSchema.parse(data).address;
      }
    }

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/awards/${id}/claim`,
      idemKey,
      requestPayload: { hasAddress: Boolean(parsedAddress) },
      statusCode: 200,
      handler: () =>
        claimAward({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          awardId: id,
          address: parsedAddress,
          requestId,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "awards.claim", noStore: true },
);
