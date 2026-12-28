import { CancelDeleteAccountRequestSchema } from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateOriginAndFetchMetadata } from "@/lib/http/security";
import { parseRequestBody, resolveAppUrl } from "@/modules/identity/http-helpers";
import { cancelAccountDeletion } from "@/modules/privacy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    validateOriginAndFetchMetadata(request, appUrl);

    const { data } = await parseRequestBody(request);
    const parsed = CancelDeleteAccountRequestSchema.parse(data);

    const result = await cancelAccountDeletion({
      token: parsed.token,
      proof: parsed.proof,
      requestId,
    });

    return apiOk(result, requestId, { status: 200, noStore: true });
  },
  { routeName: "account.delete.cancel", noStore: true },
);
