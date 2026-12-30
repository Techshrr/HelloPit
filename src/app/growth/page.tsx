import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getGrowthOverview } from "@/modules/growth";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { GrowthOverviewClient } from "./GrowthOverviewClient";

export const dynamic = "force-dynamic";

export default async function GrowthPage() {
  const [brand, auth] = await Promise.all([getPublicSiteBrand(), getServerSession()]);
  if (!auth) {
    redirect("/login?returnTo=/growth");
  }

  const overview = await getGrowthOverview(auth.user.id);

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/growth">
      <main id="main-content" className="of-container max-w-[960px] py-6 space-y-4">
        <div className="space-y-2">
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            成长中心
          </h1>
          <GrowthSubNav active="growth" features={brand.config.features} />
        </div>
        <GrowthOverviewClient initial={overview} features={brand.config.features} />
      </main>
    </AppFrame>
  );
}
