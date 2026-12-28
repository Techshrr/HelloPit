import { DecimalIdSchema } from "@/contracts/common";
import { UpdateDomainRuleRequestSchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { listDomainRuleHistory, updateDomainRule } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler<{ id: string }>(
  async (request, { requestId, params }) => {
    const id = DecimalIdSchema.parse(params.id);
    await requireAdminMfa(request, { action: "admin:access" });
    const history = await listDomainRuleHistory(id);
    return apiOk({ items: history }, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.links.history", noStore: true },
);

export const PATCH = withApiHandler<{ id: string }>(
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
    const parsed = UpdateDomainRuleRequestSchema.parse(data);
    const result = await updateDomainRule({
      id,
      action: parsed.action,
      enabled: parsed.enabled,
      expiresAt: parsed.expiresAt,
      reason: parsed.reason,
      actorId: session.user.id,
      requestId,
      ifMatchHeader: request.headers.get("if-match"),
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.policyRevision}"` },
    });
  },
  { routeName: "admin.links.update", noStore: true },
);
