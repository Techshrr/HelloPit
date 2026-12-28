import { AdminAppealsQuerySchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { listAdminAppeals } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["status", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) raw[key] = val;
    }
    const query = AdminAppealsQuerySchema.parse(raw);

    const result = await listAdminAppeals({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      status: query.status,
      page: query.page,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.appeals.list", noStore: true },
);
