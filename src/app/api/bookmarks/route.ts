import { PutBookmarkRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { setBookmark } from "@/modules/wallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const input = PutBookmarkRequestSchema.parse(data);

    await setBookmark({
      actorId: session.user.id,
      targetType: input.targetType,
      targetId: input.targetId,
      enabled: input.enabled,
    });

    return apiOk({ ok: true }, requestId, { noStore: true });
  },
  { routeName: "forum.bookmarks.put", noStore: true },
);
