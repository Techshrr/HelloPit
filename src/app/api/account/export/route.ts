import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { buildAndStoreExportJob, requestAccountExport } from "@/modules/privacy";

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

    // 异步生成加密导出包（不阻断 HTTP 响应时延，失败会在任务表标记 failed）
    void buildAndStoreExportJob(job.id).catch(() => undefined);

    return apiOk(job, requestId, { status: 202, noStore: true });
  },
  { routeName: "account.export.create", noStore: true },
);
