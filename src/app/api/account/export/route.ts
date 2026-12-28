import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { requestAccountExport } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, {
      appUrl,
      requireRecentElevation: true,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const job = await requestAccountExport({
      userId: session.user.id,
      recentlyElevated: session.recentlyElevated,
      requestId,
    });

    // 任务已写入 privacy_jobs(queued) + outbox(privacy.requested)，交由独立 Worker 异步执行
    return apiOk(job, requestId, { status: 202, noStore: true });
  },
  { routeName: "account.export.create", noStore: true },
);
