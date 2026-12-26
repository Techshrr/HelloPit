import { UpdateFollowingRequestSchema } from "@/contracts/account";
import { PageNumberSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { listFollowing, setFollowing } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });

    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? undefined);
    const data = await listFollowing(session.user.id, page, 30);

    return apiOk(data, requestId, { noStore: true });
  },
  { routeName: "account.following.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const input = UpdateFollowingRequestSchema.parse(data);

    await setFollowing({
      userId: session.user.id,
      targetType: input.targetType,
      targetId: input.targetId,
      enabled: input.enabled,
    });

    return apiOk({ ok: true }, requestId, { noStore: true });
  },
  { routeName: "account.following.put", noStore: true },
);
