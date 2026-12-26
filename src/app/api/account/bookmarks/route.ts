import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  requireAuthenticatedSession,
  resolveAppUrl,
} from "@/modules/identity/http-helpers";
import { listBookmarks } from "@/modules/wallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? undefined);
    const data = await listBookmarks(session.user.id, page, 20);

    return apiOk(data, requestId, { noStore: true });
  },
  { routeName: "account.bookmarks.get", noStore: true },
);
