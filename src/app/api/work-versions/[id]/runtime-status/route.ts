import { IdParamSchema } from "@/contracts/common";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { resolveAppUrl } from "@/modules/identity/http-helpers";
import { getWorkVersionRuntimeStatus } from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const status = await getWorkVersionRuntimeStatus({
      versionId: id,
      appUrl,
    });
    return apiOk(status, requestId, { noStore: true });
  },
  { routeName: "work-versions.runtime-status", noStore: true },
);
