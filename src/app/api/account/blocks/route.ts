import { UpdateBlocksRequestSchema } from "@/contracts/account";
import { getAppPool } from "@/db/client";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { parsePageParam, parsePageSizeParam } from "@/lib/pagination";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { setBlock } from "@/modules/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const page = parsePageParam(url.searchParams.get("page"), 1);
    const pageSize = parsePageSizeParam(url.searchParams.get("pageSize"), 20, 100);
    const offset = (page - 1) * pageSize;

    const pool = getAppPool();
    const [countRes, rowsRes] = await Promise.all([
      pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM "blocks" b
         INNER JOIN "users" u ON u."id" = b."blocked_id"
         WHERE b."user_id" = $1`,
        [session.user.id],
      ),
      pool.query<{
        id: string;
        blocked_id: string;
        username: string;
        display_name: string;
        created_at: Date;
      }>(
        `SELECT
           b."id"::text,
           b."blocked_id"::text,
           u."username",
           u."display_name",
           b."created_at"
         FROM "blocks" b
         INNER JOIN "users" u ON u."id" = b."blocked_id"
         WHERE b."user_id" = $1
         ORDER BY b."created_at" DESC, b."id" DESC
         LIMIT $2 OFFSET $3`,
        [session.user.id, pageSize, offset],
      ),
    ]);

    const total = Number(countRes.rows[0]?.count ?? "0");
    const items = rowsRes.rows.map((r) => ({
      id: r.id,
      userId: r.blocked_id,
      username: r.username,
      displayName: r.display_name,
      createdAt: r.created_at.toISOString(),
    }));

    return apiOk(
      { items, page, pageSize, hasMore: offset + items.length < total, total },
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
