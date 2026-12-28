import { DecimalIdSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { getPrivacyJobForUser } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const session = await requireAuthenticatedSession(request, {
      appUrl: resolveAppUrl(request),
    });
    const job = await getPrivacyJobForUser(id, session.user.id);
    return apiOk(job, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.jobs.get", noStore: true },
);
