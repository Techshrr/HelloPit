import { AdminWorkControlRequestSchema } from "@/contracts/works";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin/guard";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  applyWorkEmergencyControl,
  listWorkControlsSnapshot,
} from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    await requireAdminMfa(request, { action: "admin:access", appUrl });
    const snapshot = await listWorkControlsSnapshot();
    return apiOk(snapshot, requestId, { noStore: true });
  },
  { routeName: "admin.works.controls.get", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "admin:access",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const body = AdminWorkControlRequestSchema.parse(data);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/admin/works/controls`,
      idemKey,
      requestPayload: body,
      handler: () =>
        applyWorkEmergencyControl({
          actor,
          scope: body.scope,
          targetKey: body.targetKey,
          enabled: body.enabled,
          reason: body.reason,
          requestId,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "admin.works.controls.apply", noStore: true },
);
