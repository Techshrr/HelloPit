import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { UserProfileParamsSchema } from "@/contracts/account";
import { isAppError } from "@/lib/http/errors";
import { firstSearchParam, parsePageParam } from "@/lib/pagination";
import { getPublicUserProfile } from "@/modules/account";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { PublicProfileClient } from "./PublicProfileClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username } = await params;
  return {
    title: `@${username}`,
  };
}

export default async function PublicProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [rawParams, rawSearch, auth, brand] = await Promise.all([
    params,
    searchParams,
    getServerSession(),
    getPublicSiteBrand(),
  ]);

  const parsedParams = UserProfileParamsSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    notFound();
  }
  const worksEnabled = brand.config.features.works === true;
  const tabRaw = firstSearchParam(rawSearch.tab);
  const tab: "topics" | "comments" | "badges" | "works" =
    tabRaw === "comments" || tabRaw === "badges"
      ? tabRaw
      : tabRaw === "works" && worksEnabled
        ? "works"
        : "topics";
  const page = parsePageParam(rawSearch.page, 1);

  let profile;
  try {
    profile = await getPublicUserProfile({
      username: parsedParams.data.username,
      tab,
      page,
      pageSize: 20,
      worksEnabled,
    });
  } catch (err) {
    if (isAppError(err) && err.code === "NOT_FOUND") {
      notFound();
    }
    throw err;
  }

  return (
    <AppFrame
      brand={brand}
      user={toHeaderUser(auth)}
      activePath={`/u/${profile.username}`}
    >
      <main id="main-content">
        <PublicProfileClient
          profile={profile}
          isSelf={Boolean(auth && auth.user.id === profile.id)}
          worksEnabled={worksEnabled}
        />
      </main>
    </AppFrame>
  );
}
