import { IdParamSchema } from "@/contracts/common";
import { UpdateTopicRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getTopicDetail, updateTopic, withdrawTopic } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  getCurrentSessionFromRequest,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const viewer = session
      ? {
          id: session.user.id,
          role: session.user.role,
          status: session.user.status,
          mfaEnabled: session.user.mfaEnabled,
          recentlyElevated: session.recentlyElevated,
        }
      : { id: null, role: "guest" as const };

    const detail = await getTopicDetail({ topicId: id, viewer });
    return apiOk(detail, requestId, {
      status: 200,
      noStore: Boolean(session),
      headers: { ETag: `"${detail.version}"` },
    });
  },
  { routeName: "topics.detail" },
);

export const PATCH = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = UpdateTopicRequestSchema.parse(data);

    const updated = await updateTopic({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      topicId: id,
      input: parsed,
      ifMatchHeader: request.headers.get("if-match"),
      appUrl,
    });

    return apiOk(updated, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${updated.version}"` },
    });
  },
  { routeName: "topics.update", noStore: true },
);

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await withdrawTopic({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      topicId: id,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "topics.withdraw", noStore: true },
);
