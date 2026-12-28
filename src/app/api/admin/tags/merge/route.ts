import { AdminMergeTagsRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { mergeAdminTags, requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminMergeTagsRequestSchema.parse(data);

    const result = await mergeAdminTags({
      actor,
      sourceId: parsed.sourceId,
      targetId: parsed.targetId,
      preview: parsed.preview,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.tags.merge", noStore: true },
);
