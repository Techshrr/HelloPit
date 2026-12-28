import { DecimalIdSchema } from "@/contracts/common";
import { AdminPrivacyActionRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { applyAdminPrivacyJobAction } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "admin:access",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminPrivacyActionRequestSchema.parse(data);
    const result = await applyAdminPrivacyJobAction({
      id,
      action: parsed.action,
      reason: parsed.reason,
      actorId: session.user.id,
      requestId,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.privacy.action", noStore: true },
);
