import { CreateTopicRequestSchema, TopicsListQuerySchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  createTopic,
  executeIdempotent,
  listTopics,
  requireIdempotencyKey,
} from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["category", "tag", "sort", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) rawQuery[key] = val;
    }
    const query = TopicsListQuerySchema.parse(rawQuery);
    const result = await listTopics({
      category: query.category,
      tag: query.tag,
      sort: query.sort,
      page: query.page,
    });
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "topics.list" },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = CreateTopicRequestSchema.parse(data);

    const remoteIp =
      request.headers.get("cf-connecting-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/topics`,
      idemKey,
      requestPayload: parsed,
      handler: () =>
        createTopic({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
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
  { routeName: "topics.create", noStore: true },
);
