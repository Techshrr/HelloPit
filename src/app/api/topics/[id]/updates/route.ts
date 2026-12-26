import { IdParamSchema } from "@/contracts/common";
import { CreateTopicUpdateRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createTopicUpdate, listTopicUpdates } from "@/modules/topic-roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (_request, { requestId, params }) => {
    const { id } = IdParamSchema.parse(params);
    const items = await listTopicUpdates(id);
    return apiOk({ items }, requestId, { status: 200 });
  },
  { routeName: "topics.updates.list" },
);

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = CreateTopicUpdateRequestSchema.parse(data);

    const result = await createTopicUpdate({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      topicId: id,
      body: parsed.body,
      requestId,
      appUrl,
    });

    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "topics.updates.create", noStore: true },
);
