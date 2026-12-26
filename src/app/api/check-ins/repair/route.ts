import { RepairCheckInRequestSchema } from "@/contracts/growth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { performRepairCheckIn } from "@/modules/checkins";
import { executeIdempotent } from "@/modules/community/idempotency";
import {
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const limiter = getAuthRateLimiter();
    const limitRes = await limiter.consume({
      bucket: `checkin:repair:u:${session.user.id}`,
      limit: 6,
      windowSeconds: 60,
      isAuthWrite: true,
    });
    if (!limitRes.allowed) {
      throw new AppError("RATE_LIMITED", {
        message: "补签请求过于频繁，请稍后再试",
        retryAfter: limitRes.retryAfterSeconds,
      });
    }

    const { data } = await parseRequestBody(request);
    const parsed = RepairCheckInRequestSchema.parse(data);

    const idemKey = request.headers.get("idempotency-key")?.trim();
    if (idemKey) {
      if (!/^[A-Za-z0-9._:-]{8,64}$/.test(idemKey)) {
        throw new AppError("BAD_REQUEST", { message: "Idempotency-Key 格式不正确" });
      }
      const idem = await executeIdempotent({
        scope: `u:${session.user.id}:POST:/api/check-ins/repair`,
        idemKey,
        requestPayload: parsed,
        handler: () =>
          performRepairCheckIn(session.user.id, parsed.day, { confirm: parsed.confirm }),
      });
      return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
    }

    const result = await performRepairCheckIn(session.user.id, parsed.day, {
      confirm: parsed.confirm,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "checkins.repair", noStore: true },
);
