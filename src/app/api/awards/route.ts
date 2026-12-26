import { CreateAwardTipRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateIdempotencyKey } from "@/lib/http/security";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { tipWithPoint } from "@/modules/wallet";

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
    const input = CreateAwardTipRequestSchema.parse(data);

    const result = await tipWithPoint({
      actorId: session.user.id,
      targetType: input.targetType,
      targetId: input.targetId,
      idempotencyKey,
    });

    return apiOk(
      {
        id: result.id,
        version: result.version,
        status: result.status,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "forum.awards.post", noStore: true },
);
