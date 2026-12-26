import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { UserProfileParamsSchema, UserProfileQuerySchema } from "@/contracts/account";
import { isAppError } from "@/lib/http/errors";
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
  searchParams: Promise<{ tab?: string; page?: string }>;
}) {
  const rawParams = await params;
  const rawSearch = await searchParams;

  const parsedParams = UserProfileParamsSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    notFound();
  }
  const parsedQuery = UserProfileQuerySchema.safeParse({
    tab: rawSearch.tab,
    page: rawSearch.page,
  });
  const tab = parsedQuery.success ? parsedQuery.data.tab : "topics";
  const page = parsedQuery.success ? parsedQuery.data.page : 1;

  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);

  let profile;
  try {
    profile = await getPublicUserProfile({
      username: parsedParams.data.username,
      tab,
      page,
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
        />
      </main>
    </AppFrame>
  );
}
