import {
  AdminCreateLegalDraftRequestSchema,
  AdminLegalQuerySchema,
} from "@/contracts/console";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { isLegalLocale, isLegalSlug } from "@/modules/legal/templates";
import { createLegalDraft, listLegalDocumentsForAdmin } from "@/modules/privacy";
import { getLegalDocumentPreviewForAdmin } from "@/modules/privacy/legal-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    await requireAdminMfa(request, { action: "admin:access", appUrl });
    const url = new URL(request.url);
    const mode = url.searchParams.get("mode");
    if (mode === "template" || url.searchParams.get("preview") === "1") {
      const slugParam = url.searchParams.get("slug") ?? "";
      const localeParam = url.searchParams.get("locale") ?? "zh-CN";
      if (!isLegalSlug(slugParam)) {
        throw new AppError("VALIDATION_ERROR", { message: "无效的法律文档标识" });
      }
      const locale = isLegalLocale(localeParam) ? localeParam : "zh-CN";
      const preview = await getLegalDocumentPreviewForAdmin({
        slug: slugParam,
        locale,
        appUrl,
      });
      return apiOk(preview, requestId, { status: 200, noStore: true });
    }

    const query = AdminLegalQuerySchema.parse({
      slug: url.searchParams.get("slug") ?? undefined,
      locale: url.searchParams.get("locale") ?? undefined,
    });
    const items = await listLegalDocumentsForAdmin(query);
    return apiOk({ items }, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.legal.list", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AdminCreateLegalDraftRequestSchema.parse(data);
    const result = await createLegalDraft({
      slug: parsed.slug,
      locale: parsed.locale,
      body: parsed.body,
      actorId: session.user.id,
      requestId,
    });
    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "admin.legal.draft", noStore: true },
);
