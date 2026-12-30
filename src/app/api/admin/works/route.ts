import { z } from "zod";
import { PageNumberSchema } from "@/contracts/common";
import { WorkReviewStateSchema } from "@/contracts/works";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { actorFromSession } from "@/modules/admin/guard";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { listAdminWorksQueue } from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AdminWorksQuerySchema = z.strictObject({
  reviewState: z.union([WorkReviewStateSchema, z.literal("all")]).optional(),
  page: PageNumberSchema.optional(),
});

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const actor = actorFromSession(session);

    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    const rs = url.searchParams.get("reviewState") ?? url.searchParams.get("status");
    if (rs) rawQuery.reviewState = rs;
    const p = url.searchParams.get("page");
    if (p) rawQuery.page = p;

    const query = AdminWorksQuerySchema.parse(rawQuery);
    const result = await listAdminWorksQueue({
      actor,
      reviewState: query.reviewState ?? "all",
      page: query.page ?? 1,
    });

    return apiOk(result, requestId, { noStore: true });
  },
  { routeName: "admin.works.queue", noStore: true },
);
