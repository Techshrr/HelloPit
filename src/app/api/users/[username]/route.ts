import {
  UserProfileParamsSchema,
  UserProfileQuerySchema,
} from "@/contracts/account";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { getPublicUserProfile } from "@/modules/account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiHandler<{ username: string }>(
  async (request, { requestId, params }) => {
    const { username } = UserProfileParamsSchema.parse(params);
    const reqUrl = new URL(request.url);
    const query = UserProfileQuerySchema.parse({
      page: reqUrl.searchParams.get("page") ?? undefined,
      tab: reqUrl.searchParams.get("tab") ?? undefined,
    });

    const profile = await getPublicUserProfile({
      username,
      tab: query.tab,
      page: query.page,
    });

    return apiOk(profile, requestId, {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
      },
    });
  },
  { routeName: "users.public_profile" },
);
