import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  getCurrentSessionFromRequest,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await getCurrentSessionFromRequest(request, appUrl);

    if (!session) {
      return apiOk(
        {
          role: "user" as const,
          mfaEnabled: false,
        },
        requestId,
        { status: 200, noStore: true },
      );
    }

    return apiOk(
      {
        id: session.user.id,
        username: session.user.username,
        displayName: session.user.displayName,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        reauthenticated: session.recentlyElevated,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "auth.me", noStore: true },
);
