import { InstallClaimRequestSchema } from "@/contracts/auth";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateOriginAndFetchMetadata } from "@/lib/http/security";
import { claimSiteOwner } from "@/modules/install";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = process.env.APP_URL ?? new URL(request.url).origin;
    validateOriginAndFetchMetadata(request, appUrl);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("BAD_REQUEST", { message: "请求体必须是合法 JSON" });
    }
    const parsed = InstallClaimRequestSchema.parse(body);

    const pool = getAppPool();
    const result = await claimSiteOwner(pool, {
      token: parsed.token,
      challengeId: parsed.challengeId,
      password: parsed.password,
      totp: parsed.totp,
      requestId,
    });

    return apiOk(
      {
        recoveryCodes: result.recoveryCodes,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "install.claim", noStore: true },
);
