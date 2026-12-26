import { InstallEnrollRequestSchema } from "@/contracts/auth";
import { getAppPool } from "@/db/client";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { validateOriginAndFetchMetadata } from "@/lib/http/security";
import { enrollInstallMfa } from "@/modules/install";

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
    const parsed = InstallEnrollRequestSchema.parse(body);

    const pool = getAppPool();
    const enrollment = await enrollInstallMfa(pool, {
      token: parsed.token,
    });

    return apiOk(
      {
        challengeId: enrollment.challengeId,
        secret: enrollment.secret,
        otpauthUrl: enrollment.otpauthUrl,
        qrCodeDataUrl: enrollment.qrCodeDataUrl,
      },
      requestId,
      { status: 200, noStore: true },
    );
  },
  { routeName: "install.enroll", noStore: true },
);
