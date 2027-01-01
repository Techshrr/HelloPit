import { z } from "zod";
import { DecimalIdSchema, IdParamSchema, IsoDateTimeSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { resolveRequestedWorkVersion } from "@/lib/work-version-link";
import { actorFromSession } from "@/modules/admin/guard";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  getCurrentSessionFromRequest,
  parseRequestBody,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { getWorkDetail, patchWorkAdminState } from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchWorkAdminRequestSchema = z
  .strictObject({
    featured: z.boolean().optional(),
    featuredUntil: IsoDateTimeSchema.nullable().optional(),
    featuredNote: z.string().trim().max(200).nullable().optional(),
    displayStatus: z.enum(["published", "paused", "disabled"]).optional(),
    disabledReason: z.string().trim().max(400).nullable().optional(),
  })
  .refine(
    (data) => data.featured !== undefined || data.displayStatus !== undefined,
    { message: "必须至少指定 featured 或 displayStatus 字段" },
  );

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const url = new URL(request.url);
    const rawVersionId = url.searchParams.get("versionId");
    const rawVersionParam = url.searchParams.get("version");
    const initialRequestedVersionId =
      rawVersionId && DecimalIdSchema.safeParse(rawVersionId).success ? rawVersionId : null;

    const session = await getCurrentSessionFromRequest(request, appUrl);
    const actor = session
      ? actorFromSession(session)
      : { id: null, role: "guest" as const };

    let detail = await getWorkDetail({
      workId: id,
      requestedVersionId: initialRequestedVersionId,
      actor,
      appUrl,
    });

    const versionResolution = resolveRequestedWorkVersion(detail.versions, {
      versionId: rawVersionId,
      version: rawVersionParam,
      currentVersionId: detail.currentVersionId,
    });

    if (
      versionResolution.status === "matched" &&
      detail.activeVersion?.id !== versionResolution.version.id
    ) {
      detail = await getWorkDetail({
        workId: id,
        requestedVersionId: versionResolution.version.id,
        actor,
        appUrl,
      });
    } else if (
      versionResolution.status === "unavailable" ||
      versionResolution.status === "ambiguous"
    ) {
      detail = {
        ...detail,
        activeVersion: null,
        allowedActions: {
          ...detail.allowedActions,
          canRun: false,
          canOpenExternal: false,
          canSubmitVersion: false,
        },
      };
    }

    return apiOk({ ...detail, versionResolution }, requestId, { noStore: true });
  },
  { routeName: "works.detail", noStore: true },
);

export const PATCH = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { id } = IdParamSchema.parse(params);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const { data } = await parseRequestBody(request);
    const body = PatchWorkAdminRequestSchema.parse(data);
    const actor = actorFromSession(session);

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:PATCH:/api/works/${id}`,
      idemKey,
      requestPayload: body,
      handler: () =>
        patchWorkAdminState({
          workId: id,
          actor,
          requestId,
          featured: body.featured,
          featuredUntil: body.featuredUntil,
          featuredNote: body.featuredNote,
          displayStatus: body.displayStatus,
          disabledReason: body.disabledReason,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "works.patch", noStore: true },
);
