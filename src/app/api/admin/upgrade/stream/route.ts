import { AdminUpgradeStreamQuerySchema } from "@/contracts/console";
import { withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  UpdaterClient,
  buildReleaseSseResponse,
  getReleaseEventsForStream,
} from "@/modules/releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request) => {
    await requireAdminMfa(request, { action: "site:upgrade" });
    const url = new URL(request.url);
    const parsed = AdminUpgradeStreamQuerySchema.parse({
      jobId: url.searchParams.get("jobId") ?? "",
    });
    const lastEventHeader =
      request.headers.get("last-event-id") ?? url.searchParams.get("lastEventId") ?? "0";
    const lastEventSeq = Number.parseInt(lastEventHeader, 10);
    const safeLastSeq = Number.isFinite(lastEventSeq) && lastEventSeq >= 0 ? lastEventSeq : 0;

    // 从持久化 release_events 按 Last-Event-ID 断点续传重放
    const events = await getReleaseEventsForStream({
      releaseId: parsed.jobId,
      lastEventSeq: safeLastSeq,
    });
    if (events.length > 0) {
      const last = events[events.length - 1]!;
      const terminalStage =
        last.stage === "succeeded" ||
        last.stage === "rolled_back" ||
        last.stage === "failed" ||
        last.stage === "maintenance"
          ? last.stage
          : undefined;
      return buildReleaseSseResponse({
        jobId: parsed.jobId,
        events,
        terminalStage,
      });
    }

    // 若本地尚无持久化事件且已配置 Updater，则代理受控 SSE 流
    const client = new UpdaterClient();
    if (client.isConfigured()) {
      const upstream = await client.openStream(parsed.jobId, String(safeLastSeq));
      if (upstream.ok && upstream.body) {
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "private, no-store, no-transform",
            connection: "keep-alive",
            "x-content-type-options": "nosniff",
          },
        });
      }
    }

    return buildReleaseSseResponse({
      jobId: parsed.jobId,
      events: [],
    });
  },
  { routeName: "admin.upgrade.stream", noStore: true },
);
