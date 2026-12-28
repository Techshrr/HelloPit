import { IdParamSchema } from "@/contracts/common";
import { CreateCommentRequestSchema, TopicCommentsQuerySchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  createComment,
  executeIdempotent,
  listTopicCommentsWithSummary,
  requireIdempotencyKey,
} from "@/modules/community";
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
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["page", "only_op"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) rawQuery[key] = val;
    }
    const query = TopicCommentsQuerySchema.parse(rawQuery);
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

    const result = await listTopicCommentsWithSummary({
      topicId: id,
      page: query.page,
      onlyOp: query.only_op === 1 ? 1 : 0,
      viewer,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: Boolean(session),
    });
  },
  { routeName: "topics.comments.list" },
);

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = CreateCommentRequestSchema.parse(data);

    const remoteIp =
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/topics/${id}/comments`,
      idemKey,
      requestPayload: parsed,
      handler: () =>
        createComment({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          topicId: id,
          input: parsed,
          appUrl,
          remoteIp,
        }),
    });

    return apiOk(idem.data, requestId, {
      status: idem.statusCode,
      noStore: true,
      headers: { ETag: `"${idem.data.version}"` },
    });
  },
  { routeName: "topics.comments.create", noStore: true },
);
