import { apiOk, withApiHandler } from "@/lib/http/response";

export const dynamic = "force-dynamic";

/**
 * 进程存活探针（liveness）：仅代表 Web 进程可响应 HTTP，不检测外部依赖。
 */
export const GET = withApiHandler(
  async (_request, { requestId }) => {
    return apiOk(
      {
        status: "ok",
        version: process.env.APP_VERSION ?? "0.1.0-m0",
        requestId,
      },
      requestId,
      { noStore: true },
    );
  },
  { routeName: "healthz", noStore: true },
);
