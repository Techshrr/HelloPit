import { DecimalIdSchema } from "@/contracts/common";
import { RevertDomainRuleRequestSchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { revertDomainRule } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "site:settings",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = RevertDomainRuleRequestSchema.parse(data);
    const result = await revertDomainRule({
      id,
      targetRevision: parsed.revision,
      reason: parsed.reason,
      actorId: session.user.id,
      requestId,
    });
    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.policyRevision}"` },
    });
  },
  { routeName: "admin.links.revert", noStore: true },
);
