import { AccountPostsQuerySchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { listMyPosts } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const url = new URL(request.url);
    const query = AccountPostsQuerySchema.parse({
      status: url.searchParams.get("status") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
    });

    const data = await listMyPosts(session.user.id, {
      status: query.status,
      page: query.page ?? 1,
      pageSize: 20,
    });

    return apiOk(data, requestId, { noStore: true });
  },
  { routeName: "account.posts.get", noStore: true },
);
