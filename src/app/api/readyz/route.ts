import { runReadinessChecks } from "@/lib/health/checks";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * 服务就绪探针（readiness）：校验 PostgreSQL（必需）与 Redis（可选，故障标 degraded）。
 * PG 不可用时返回 503 not_ready；PG 正常时返回 200 ready，并明确透出各依赖状态。
 */
export const GET = withApiHandler(
  async (_request, { requestId }) => {
    const snapshot = await runReadinessChecks();

    if (snapshot.status === "ready") {
      return apiOk(
        {
          status: snapshot.status,
          version: process.env.APP_VERSION ?? "0.1.0-m0",
          checks: snapshot.checks,
        },
        requestId,
        { noStore: true },
      );
    }

    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "DEPENDENCY_UNAVAILABLE",
          message: "关键依赖不可用，服务尚未就绪",
          requestId,
          details: {
            status: snapshot.status,
            checks: snapshot.checks,
          },
        },
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "private, no-store",
          "X-Request-Id": requestId,
        },
      },
    );
  },
  { routeName: "readyz", noStore: true },
);
