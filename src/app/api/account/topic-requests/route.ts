import { AccountTopicRequestsQuerySchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { listMyTopicRequests } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["status", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) rawQuery[key] = val;
    }
    const query = AccountTopicRequestsQuerySchema.parse(rawQuery);

    const result = await listMyTopicRequests({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      status: query.status,
      page: query.page,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.topic-requests.list", noStore: true },
);
