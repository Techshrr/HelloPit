import { InspectOutboundRequestSchema } from "@/contracts/outbound";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { inspectOutboundForAdmin } from "@/modules/outbound";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session } = await requireAdminMfa(request, {
      action: "admin:access",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = InspectOutboundRequestSchema.parse(data);
    const verdict = await inspectOutboundForAdmin({
      url: parsed.url,
      origin: new URL(appUrl).origin,
    });
    return apiOk(verdict, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.outbound.inspect", noStore: true },
);
