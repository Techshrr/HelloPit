import { AdminModeratorsQuerySchema, AssignModeratorRequestSchema } from "@/contracts/roles";
import { apiOk, withApiHandler } from "@/lib/http/response";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { inviteModerator, listAdminModerators } from "@/modules/moderators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const session = await requireAuthenticatedSession(request, { appUrl });
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["categoryId", "page"] as const) {
      const val = url.searchParams.get(key);
      if (val !== null) raw[key] = val;
    }
    const query = AdminModeratorsQuerySchema.parse(raw);

    const result = await listAdminModerators({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      categoryId: query.categoryId,
      page: query.page,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.moderators.list", noStore: true },
);

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl, requireRecentElevation: true });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = AssignModeratorRequestSchema.parse(data);

    const result = await inviteModerator({
      actor: {
        id: session.user.id,
        role: session.user.role,
        status: session.user.status,
        mfaEnabled: session.user.mfaEnabled,
        recentlyElevated: session.recentlyElevated,
      },
      userId: parsed.userId,
      categoryIds: parsed.categoryIds,
      permissions: parsed.permissions,
      startsAt: parsed.startsAt,
      endsAt: parsed.endsAt,
      publicNote: parsed.publicNote,
      reason: parsed.reason,
      requestId,
    });

    return apiOk(result, requestId, { status: 201, noStore: true });
  },
  { routeName: "admin.moderators.invite", noStore: true },
);
