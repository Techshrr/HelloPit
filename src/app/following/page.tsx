import { redirect } from "next/navigation";
import { listBlocks, listFollowing } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { FollowingClient } from "./FollowingClient";

export const dynamic = "force-dynamic";

export default async function FollowingPage() {
  const [brand, auth] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
  ]);

  if (!auth) {
    redirect("/login?returnTo=/following");
  }

  const [followingData, blocks] = await Promise.all([
    listFollowing(auth.user.id, 1, 50),
    listBlocks(auth.user.id),
  ]);

  const brandProps = {
    name: brand.name,
    shortName: brand.shortName,
    logoUrl: brand.logoUrl,
    darkLogoUrl: brand.darkLogoUrl,
    iconUrl: brand.iconUrl,
    brandVersion: brand.brandVersion,
    icp: brand.icp,
    policeRecord: brand.policeRecord,
  };

  return (
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/following">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div>
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            关注与屏蔽管理
          </h1>
          <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
            管理你订阅的主题、分类、标签，以及个人屏蔽名单。
          </p>
        </div>

        <FollowingClient initialFollowing={followingData.items} initialBlocks={blocks} />
      </main>
    </AppFrame>
  );
}
