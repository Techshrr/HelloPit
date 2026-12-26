import { DraftContextParamsSchema, SaveDraftRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { deleteDraft, saveDraft } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { context } = DraftContextParamsSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = SaveDraftRequestSchema.parse(data);

    const saved = await saveDraft({
      userId: session.user.id,
      context,
      content: parsed.content,
    });

    return apiOk(saved, requestId, {
      status: 200,
      noStore: true,
      headers: { ETag: `"${saved.version}"` },
    });
  },
  { routeName: "drafts.save", noStore: true },
);

export const DELETE = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { context } = DraftContextParamsSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const result = await deleteDraft({
      userId: session.user.id,
      context,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "drafts.delete", noStore: true },
);
