import { DeleteAccountRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { requestAccountDeletion } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, {
      appUrl,
      requireRecentElevation: true,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = DeleteAccountRequestSchema.parse(data);

    const result = await requestAccountDeletion({
      userId: session.user.id,
      usernameInput: parsed.username,
      confirm: parsed.confirm,
      recentlyElevated: session.recentlyElevated,
      requestId,
      appUrl,
    });

    return apiOk(
      {
        jobId: result.jobId,
        dueAt: result.dueAt,
        status: "closing",
      },
      requestId,
      { status: 202, noStore: true },
    );
  },
  { routeName: "account.delete.request", noStore: true },
);
