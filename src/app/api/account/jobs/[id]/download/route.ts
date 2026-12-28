import { DecimalIdSchema } from "@/contracts/common";
import { withApiHandler } from "@/lib/http/response";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { downloadExportJob } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const session = await requireAuthenticatedSession(request, {
      appUrl: resolveAppUrl(request),
    });
    const file = await downloadExportJob({
      jobId: id,
      userId: session.user.id,
    });

    return new Response(new Uint8Array(file.buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      },
    });
  },
  { routeName: "account.jobs.download", noStore: true },
);
