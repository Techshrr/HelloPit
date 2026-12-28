import { IdParamSchema } from "@/contracts/common";
import { AdminCaseDecisionRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { decideCase } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const { id } = IdParamSchema.parse(params);
    const { data } = await parseRequestBody(request);
    const parsed = AdminCaseDecisionRequestSchema.parse(data);

    const result = await decideCase({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      caseId: id,
      decision: parsed.decision,
      reason: parsed.reason,
      publicSummary: parsed.publicSummary,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.cases.decision", noStore: true },
);
