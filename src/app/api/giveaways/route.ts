import {
  GiveawayWriteRequestSchema,
  GiveawaysListQuerySchema,
} from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  executeIdempotent,
  requireIdempotencyKey,
} from "@/modules/community/idempotency";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createGiveawayDraft, listPublicGiveaways } from "@/modules/giveaways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    for (const key of ["state", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) rawQuery[key] = val;
    }
    const query = GiveawaysListQuerySchema.parse(rawQuery);
    const result = await listPublicGiveaways({
      state: query.state,
      page: query.page,
    });
    return apiOk(result, requestId, { status: 200 });
  },
  { routeName: "giveaways.list" },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const url = new URL(request.url);
    const wantOfficial =
      url.searchParams.get("official") === "1" &&
      (session.user.role === "admin" || session.user.role === "owner");

    const { data } = await parseRequestBody(request);
    const parsed = GiveawayWriteRequestSchema.parse(data);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/giveaways`,
      idemKey,
      requestPayload: { ...parsed, official: wantOfficial },
      statusCode: 201,
      handler: () =>
        createGiveawayDraft({
          actor: {
            id: session.user.id,
            role: session.user.role,
            status: session.user.status,
            mfaEnabled: session.user.mfaEnabled,
            recentlyElevated: session.recentlyElevated,
          },
          fields: parsed.fields,
          official: wantOfficial,
          requestId,
        }),
    });

    return apiOk(idem.data, requestId, {
      status: idem.statusCode,
      noStore: true,
      headers: { ETag: `"${idem.data.version ?? 0}"` },
    });
  },
  { routeName: "giveaways.create", noStore: true },
);
