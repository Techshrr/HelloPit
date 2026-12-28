import { IdParamSchema } from "@/contracts/common";
import { AdminUserActionRequestSchema } from "@/contracts/console";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateIdempotencyKey } from "@/lib/http/security";
import { executeAdminUserAction, requireAdminMfa } from "@/modules/admin";
import { executeIdempotent } from "@/modules/community/idempotency";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const { session, actor } = await requireAdminMfa(request, {
      action: "user:manage",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminUserActionRequestSchema.parse(data);

    const runAction = () =>
      executeAdminUserAction({
        actor,
        userId: id,
        action: parsed.action,
        reason: parsed.reason,
        caseId: parsed.params?.caseId,
        until: parsed.params?.until,
        delta: parsed.params?.delta,
        requestId,
      });

    if (request.headers.has("idempotency-key") || request.headers.has("x-idempotency-key")) {
      const idemKey = validateIdempotencyKey(request.headers);
      const idem = await executeIdempotent({
        scope: `u:${session.user.id}:POST:/api/admin/users/${id}/action`,
        idemKey,
        requestPayload: parsed,
        statusCode: 200,
        handler: runAction,
      });
      return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
    }

    const result = await runAction();
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.users.action", noStore: true },
);
