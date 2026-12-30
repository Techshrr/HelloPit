import { IdParamSchema } from "@/contracts/common";
import { CreateWorkVersionRequestSchema } from "@/contracts/works";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { actorFromSession } from "@/modules/admin/guard";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createWorkVersion } from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const body = CreateWorkVersionRequestSchema.parse(data);
    const actor = actorFromSession(session);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/works/${id}/versions`,
      idemKey,
      requestPayload: body,
      statusCode: 201,
      handler: () =>
        createWorkVersion({
          workId: id,
          actor,
          input: {
            label: body.label,
            tagline: body.tagline,
            changeNote: body.changeNote,
            ask: body.ask,
            privacyNote: body.privacyNote,
            runtimeNote: body.runtimeNote,
            delivery: body.delivery,
            moduleKey: body.moduleKey ?? null,
            externalUrl: body.externalUrl ?? null,
            externalRequiresLogin: body.externalRequiresLogin,
            manifest: body.manifest as Record<string, unknown> | undefined,
            coverAssetId: body.coverAssetId ?? null,
            coverAlt: body.coverAlt,
            mediaAssetIds: body.mediaAssetIds,
            feedbackIds: body.feedbackIds,
            rightsConfirmed: body.rightsConfirmed,
          },
          appUrl,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "works.versions.create", noStore: true },
);
