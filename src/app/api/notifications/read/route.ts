import { ReadNotificationsRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateIdempotencyKey } from "@/lib/http/security";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { markNotificationsRead } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idempotencyKey = validateIdempotencyKey(request.headers);

    const { data } = await parseRequestBody(request);
    const input = ReadNotificationsRequestSchema.parse(data);

    await markNotificationsRead({
      userId: session.user.id,
      ids: input.ids,
      throughId: input.throughId,
      idempotencyKey,
    });

    return apiOk({ ok: true }, requestId, { noStore: true });
  },
  { routeName: "notifications.read.post", noStore: true },
);
