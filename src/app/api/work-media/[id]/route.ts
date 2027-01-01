import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { actorFromSession } from "@/modules/admin/guard";
import {
  assertWriteRequestSecurity,
  getCurrentSessionFromRequest,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  deleteUnusedWorkMediaAsset,
  readDerivedWorkMediaAsset,
} from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const session = await getCurrentSessionFromRequest(request, appUrl);
    const actor = session
      ? actorFromSession(session)
      : { id: null, role: "guest" as const };

    const media = await readDerivedWorkMediaAsset({
      assetId: id,
      actor,
    });

    return new Response(new Uint8Array(media.buffer), {
      status: 200,
      headers: {
        "Content-Type": media.mime,
        "Content-Length": String(media.buffer.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": media.isPublic ? "public, max-age=300" : "private, no-store",
        "X-Request-Id": requestId,
        ETag: `"${media.digest}"`,
      },
    });
  },
  { routeName: "work-media.get", noStore: false },
);

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const actor = actorFromSession(session);

    const result = await deleteUnusedWorkMediaAsset({
      assetId: id,
      actor,
    });

    return apiOk(result, requestId, { noStore: true });
  },
  { routeName: "work-media.delete", noStore: true },
);
