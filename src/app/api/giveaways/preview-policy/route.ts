import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  buildEntryPolicyPreviews,
  validateEntryPolicyStrict,
} from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const policy = validateEntryPolicyStrict(data.entryPolicy);
    const previews = buildEntryPolicyPreviews(policy);

    return apiOk({ policy, previews }, requestId, { status: 200, noStore: true });
  },
  { routeName: "giveaways.preview-policy", noStore: true },
);
