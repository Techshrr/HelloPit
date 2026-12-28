import { CreateReportRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createReport } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = CreateReportRequestSchema.parse(data);

    const result = await createReport({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      reason: parsed.reason,
      detail: parsed.detail,
      requestId,
    });

    return apiOk(result, requestId, { status: result.duplicate ? 200 : 201, noStore: true });
  },
  { routeName: "reports.create", noStore: true },
);
