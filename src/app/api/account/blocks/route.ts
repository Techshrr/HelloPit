import { UpdateBlocksRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { listBlocks, setBlock } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const items = await listBlocks(session.user.id);
    return apiOk(
      { items, page: 1, pageSize: items.length || 20, hasMore: false, total: items.length },
      requestId,
      { noStore: true },
    );
  },
  { routeName: "account.blocks.get", noStore: true },
);

export const PUT = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });

    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const input = UpdateBlocksRequestSchema.parse(data);

    await setBlock({
      userId: session.user.id,
      blockedUserId: input.userId,
      enabled: input.enabled,
    });

    return apiOk({ ok: true }, requestId, { noStore: true });
  },
  { routeName: "account.blocks.put", noStore: true },
);
