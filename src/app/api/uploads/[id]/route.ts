import { IdParamSchema } from "@/contracts/common";
import { withApiHandler } from "@/lib/http/response";
import { getCurrentSessionFromRequest, resolveAppUrl } from "@/modules/identity/http-helpers";
import { authorizeAndReadAsset } from "@/modules/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler(
  async (request, { requestId, params }) => {
    const appUrl = resolveAppUrl(request);
    const { id } = IdParamSchema.parse(params);
    const url = new URL(request.url);
    const variantParam = url.searchParams.get("size") === "64" ? "avatar64" : "default";

    const session = await getCurrentSessionFromRequest(request, appUrl);
    const viewer = session
      ? {
          id: session.user.id,
          role: session.user.role,
          status: session.user.status,
          mfaEnabled: session.user.mfaEnabled,
          recentlyElevated: session.recentlyElevated,
        }
      : { id: null, role: "guest" as const };

    const asset = await authorizeAndReadAsset({
      assetId: id,
      viewer,
      variant: variantParam,
    });

    return new Response(new Uint8Array(asset.buffer), {
      status: 200,
      headers: {
        "Content-Type": asset.mime,
        "Content-Length": String(asset.buffer.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": asset.isPublic ? "public, max-age=60, must-revalidate" : "private, no-store",
        "X-Request-Id": requestId,
        ETag: `"${asset.digest}"`,
      },
    });
  },
  { routeName: "uploads.get", noStore: false },
);
