import { ModeratorWorkbenchQuerySchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAuthenticatedSession, resolveAppUrl } from "@/modules/identity/http-helpers";
import { getModeratorWorkbench } from "@/modules/moderators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["categoryId", "tab", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) raw[key] = val;
    }
    const query = ModeratorWorkbenchQuerySchema.parse(raw);

    const result = await getModeratorWorkbench({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      categoryId: query.categoryId,
      tab: query.tab,
      page: query.page,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "moderation.workbench", noStore: true },
);
