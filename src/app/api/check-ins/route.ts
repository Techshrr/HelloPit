import { CheckInCalendarQuerySchema } from "@/contracts/growth";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getCheckInCalendar, performActualCheckIn } from "@/modules/checkins";
import { executeIdempotent } from "@/modules/community/idempotency";
import {
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    const month = url.searchParams.get("month");
    if (month !== null) raw.month = month;
    const query = CheckInCalendarQuerySchema.parse(raw);
    const data = await getCheckInCalendar(session.user.id, query.month);
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "checkins.calendar", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    // 每账号每分钟最多 6 次写入，命中后仍可通过 GET 读取结果
    const limiter = getAuthRateLimiter();
    const limitRes = await limiter.consume({
      bucket: `checkin:u:${session.user.id}`,
      limit: 6,
      windowSeconds: 60,
      isAuthWrite: true,
    });
    if (!limitRes.allowed) {
      throw new AppError("RATE_LIMITED", {
        message: "签到请求过于频繁，请稍后再试或先查看月历状态",
        retryAfter: limitRes.retryAfterSeconds,
      });
    }

    // 严禁客户端传实签日期；支持客户端携带 Idempotency-Key 保证跨午夜重试返回原收据
    const idemKey = request.headers.get("idempotency-key")?.trim();
    if (idemKey) {
      if (!/^[A-Za-z0-9._:-]{8,64}$/.test(idemKey)) {
        throw new AppError("BAD_REQUEST", { message: "Idempotency-Key 格式不正确" });
      }
      const idem = await executeIdempotent({
        scope: `u:${session.user.id}:POST:/api/check-ins`,
        idemKey,
        requestPayload: { action: "actual_checkin" },
        handler: () => performActualCheckIn(session.user.id),
      });
      return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
    }

    const result = await performActualCheckIn(session.user.id);
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "checkins.create", noStore: true },
);
