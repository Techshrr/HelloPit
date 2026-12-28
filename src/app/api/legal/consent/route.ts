import { LegalConsentRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { recordUserLegalConsents } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = LegalConsentRequestSchema.parse(data);
    const result = await recordUserLegalConsents({
      userId: session.user.id,
      policyIds: parsed.policyIds,
      policyRevision: parsed.policyRevision,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "legal.consent", noStore: true },
);
