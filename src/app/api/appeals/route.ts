import { PageNumberSchema } from "@/contracts/common";
import { CreateAppealRequestSchema } from "@/contracts/forum";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { createAppeal, listMyAppeals } from "@/modules/moderation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const page = PageNumberSchema.parse(url.searchParams.get("page") ?? 1);
    const result = await listMyAppeals({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      page,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "appeals.list_own", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = CreateAppealRequestSchema.parse(data);

    const result = await createAppeal({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
      },
      caseId: parsed.caseId,
      statement: parsed.statement,
      requestId,
    });

    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "appeals.create", noStore: true },
);
