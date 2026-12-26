import { NotificationsQuerySchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { listNotifications } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const url = new URL(request.url);
    const unreadRaw = url.searchParams.get("unread");
    const query = NotificationsQuerySchema.parse({
      page: url.searchParams.get("page") ?? undefined,
      unread:
        unreadRaw === "1" || unreadRaw === "true"
          ? true
          : unreadRaw === "0" || unreadRaw === "false"
            ? false
            : undefined,
    });

    const data = await listNotifications(session.user.id, {
      page: query.page ?? 1,
      pageSize: 20,
      unreadOnly: Boolean(query.unread),
    });

    return apiOk(data, requestId, { noStore: true });
  },
  { routeName: "notifications.get", noStore: true },
);
