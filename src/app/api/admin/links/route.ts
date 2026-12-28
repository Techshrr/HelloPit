import {
  AdminLinksQuerySchema,
  CreateDomainRuleRequestSchema,
} from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createDomainRule, listDomainRulesForAdmin } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    await requireAdminMfa(request, { action: "admin:access" });
    const url = new URL(request.url);
    const query = AdminLinksQuerySchema.parse({
      action: url.searchParams.get("action") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
    });
    const includeHistory = url.searchParams.get("history") === "1";
    const result = await listDomainRulesForAdmin({
      ...query,
      includeHistory,
    });
    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.policyRevision}"` },
    });
  },
  { routeName: "admin.links.list", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "site:settings",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const url = new URL(request.url);
    const dryRun = url.searchParams.get("dryRun") === "1";
    const { data } = await parseRequestBody(request);
    const parsed = CreateDomainRuleRequestSchema.parse(data);
    const result = await createDomainRule({
      host: parsed.host,
      includeSubdomains: parsed.includeSubdomains,
      action: parsed.action,
      reason: parsed.reason,
      expiresAt: parsed.expiresAt ?? null,
      actorId: session.user.id,
      requestId,
      ifMatchHeader: request.headers.get("if-match"),
      dryRun,
    });

    return apiOk(result, requestId, {
      status: dryRun ? 200 : 201,
      noStore: true,
      headers: { ETag: `"${result.policyRevision}"` },
    });
  },
  { routeName: "admin.links.create", noStore: true },
);
