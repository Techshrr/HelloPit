import { ToggleRankingRequestSchema } from "@/contracts/growth";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getAdminRankingsStatus, requireAdminMfa, toggleAdminRankingBoard } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const { actor } = await requireAdminMfa(request, { action: "site:settings" });
    const data = await getAdminRankingsStatus({ actor });
    return apiOk(data, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.rankings.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:settings",
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = ToggleRankingRequestSchema.parse(data);

    const result = await toggleAdminRankingBoard({
      actor,
      board: parsed.board,
      enabled: parsed.enabled,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.rankings.toggle", noStore: true },
);
