import {
  OutboundRefParamsSchema,
  ReportOutboundRequestSchema,
} from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  applyOutboundSecurityHeaders,
  reportOutboundLink,
} from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler<{ ref: string }>(
  async (request, { requestId, params }) => {
    const parsedParams = OutboundRefParamsSchema.parse(params);
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = ReportOutboundRequestSchema.parse(data);

    const origin = new URL(appUrl).origin;
    const result = await reportOutboundLink({
      ref: parsedParams.ref,
      reporterId: session.user.id,
      reason: parsed.reason,
      detail: parsed.detail,
      origin,
    });

    const res = apiOk(result, requestId, { status: 201, noStore: true });
    applyOutboundSecurityHeaders(res.headers);
    return res;
  },
  { routeName: "outbound.report", noStore: true },
);
