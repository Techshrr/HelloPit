import { IdParamSchema } from "@/contracts/common";
import { GiveawayWriteRequestSchema } from "@/contracts/giveaways";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  getCurrentSessionFromRequest,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  getPublicGiveawayDetail,
  listPublicGiveawayResults,
  updateGiveawayDraft,
} from "@/modules/giveaways";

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
        }
      : null;

    const detail = await getPublicGiveawayDetail({ giveawayId: id, viewer, appUrl });
    const results =
      detail.state === "drawn" || detail.state === "fulfilling" || detail.state === "closed"
        ? await listPublicGiveawayResults(id)
        : [];

    return apiOk({ ...detail, results }, requestId, {
      status: 200,
      noStore: Boolean(session) || detail.state === "draft" || detail.state === "submitted",
      headers: { ETag: `"${detail.version ?? 0}"` },
    });
  },
  { routeName: "giveaways.detail" },
);

export const PATCH = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = GiveawayWriteRequestSchema.parse(data);
    const ifMatch = request.headers.get("if-match");

    const result = await updateGiveawayDraft({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      giveawayId: id,
      fields: parsed.fields,
      ifMatchHeader: ifMatch,
      requestId,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.version ?? 0}"` },
    });
  },
  { routeName: "giveaways.update", noStore: true },
);
