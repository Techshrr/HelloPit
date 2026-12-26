import { IdParamSchema } from "@/contracts/common";
import { EnterGiveawayRequestSchema } from "@/contracts/giveaways";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  getAuthRateLimiter,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  enterGiveawayByButton,
  withdrawGiveawayEntry,
} from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    // 限流：每人每分钟 6 次（docs/18）
    const limiter = getAuthRateLimiter();
    const rate = await limiter.consume({
      bucket: `giveaway_enter:u:${session.user.id}`,
      limit: 6,
      windowSeconds: 60,
      isAuthWrite: true,
    });
    if (!rate.allowed) {
      throw new AppError("RATE_LIMITED", {
        message: "报名操作过于频繁，请稍后重试",
        retryAfter: rate.retryAfterSeconds,
      });
    }

    const { data } = await parseRequestBody(request);
    const parsed = EnterGiveawayRequestSchema.parse(data);

    const result = await enterGiveawayByButton({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      giveawayId: id,
      rulesRevision: parsed.rulesRevision,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "giveaways.enter", noStore: true },
);

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await withdrawGiveawayEntry({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      giveawayId: id,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "giveaways.withdraw", noStore: true },
);
