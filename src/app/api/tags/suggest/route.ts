import { ProposeTagRequestSchema, TagSuggestQuerySchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  proposeTag,
  requireIdempotencyKey,
  suggestTags,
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
    const query = TagSuggestQuerySchema.parse({
      q: url.searchParams.get("q") ?? "",
    });
    const result = await suggestTags(query.q);
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "tags.suggest.get" },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const parsed = ProposeTagRequestSchema.parse(data);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/tags/suggest`,
      idemKey,
      requestPayload: parsed,
      handler: () => proposeTag({ userId: session.user.id, label: parsed.label }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "tags.suggest.post", noStore: true },
);
