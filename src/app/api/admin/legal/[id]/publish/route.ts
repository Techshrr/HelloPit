import { DecimalIdSchema } from "@/contracts/common";
import { AdminPublishLegalRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { publishLegalDraftById } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "legal:publish",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminPublishLegalRequestSchema.parse(data);
    const result = await publishLegalDraftById({
      id,
      effectiveAt: parsed.effectiveAt,
      mandatory: parsed.mandatory,
      reason: parsed.reason,
      actorId: session.user.id,
      requestId,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.legal.publish", noStore: true },
);
