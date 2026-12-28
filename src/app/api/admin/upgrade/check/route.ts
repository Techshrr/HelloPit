import { z } from "zod";
import { DecimalIdSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { requireAdminMfa } from "@/modules/admin";
import {
  assertWriteRequestSecurity,
  parseRequestBody,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import { runReleaseCheck } from "@/modules/releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CheckBodySchema = z.strictObject({
  releaseId: DecimalIdSchema.optional(),
});

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const { session, actor } = await requireAdminMfa(request, {
      action: "site:upgrade",
      requireRecentElevation: true,
      appUrl,
    });
    assertWriteRequestSecurity({ request, names, session, appUrl });

    const { data } = await parseRequestBody(request);
    const parsed = CheckBodySchema.parse(data ?? {});
    const result = await runReleaseCheck({
      actor,
      requestId,
      releaseId: parsed.releaseId,
    });
    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "admin.upgrade.check", noStore: true },
);
