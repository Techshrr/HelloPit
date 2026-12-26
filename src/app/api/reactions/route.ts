import { PutReactionRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { setReaction } from "@/modules/wallet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const input = PutReactionRequestSchema.parse(data);

    await setReaction({
      actorId: session.user.id,
      targetType: input.targetType,
      targetId: input.targetId,
      value: input.value,
    });

    return apiOk({ ok: true }, requestId, { noStore: true });
  },
  { routeName: "forum.reactions.put", noStore: true },
);
