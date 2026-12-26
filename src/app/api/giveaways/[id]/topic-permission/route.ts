import { IdParamSchema } from "@/contracts/common";
import { TopicPermissionRespondRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { respondTopicPermission } from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = TopicPermissionRespondRequestSchema.parse(data);

    const result = await respondTopicPermission({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      giveawayId: id,
      rulesRevision: parsed.rulesRevision,
      accept: parsed.accept,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "giveaways.topic-permission.respond", noStore: true },
);
