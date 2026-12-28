import { GetSettingsQuerySchema, UpdateSettingsRequestSchema } from "@/contracts/settings";
import { getAppPool } from "@/db/client";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { PgSiteRepository, SiteSettingsService } from "@/modules/site";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    await requireAdminMfa(request, { action: "site:settings" });
    const url = new URL(request.url);
    const query = GetSettingsQuerySchema.parse({
      section: url.searchParams.get("section") ?? "site",
    });

    const repo = new PgSiteRepository(getAppPool());
    const service = new SiteSettingsService(repo);
    const [record, effective, historyRows] = await Promise.all([
      service.getSectionForAdmin(query.section),
      service.getEffectiveSection(query.section),
      repo.listPublishedHistory(query.section, 10),
    ]);

    return apiOk(
      {
        ...record,
        publishedVersion: effective.version,
        publishedRevision: effective.revision,
        history: historyRows.map((row) => ({
          revision: row.revision,
          state: row.state,
          updatedAt: row.updatedAt,
          values: row.value,
        })),
      },
      requestId,
      {
        status: 200,
        noStore: true,
        headers: { ETag: `"${record.version}"` },
      },
    );
  },
  { routeName: "admin.settings.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = UpdateSettingsRequestSchema.parse(data);

    const service = new SiteSettingsService(new PgSiteRepository(getAppPool()));
    const result = await service.updateSection({
      section: parsed.section,
      mode: parsed.mode,
      fields: parsed.fields,
      reason: parsed.reason,
      ifMatchHeader: request.headers.get("if-match"),
      actorId: session.user.id,
      requestId,
    });

    return apiOk(result, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${result.version}"` },
    });
  },
  { routeName: "admin.settings.update", noStore: true },
);
