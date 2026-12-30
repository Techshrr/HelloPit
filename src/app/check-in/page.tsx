import { redirect } from "next/navigation";
import { firstSearchParam } from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { getCheckInCalendar } from "@/modules/checkins";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { CheckInCalendarClient } from "./CheckInCalendarClient";

export const dynamic = "force-dynamic";

export default async function CheckInPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);
  if (!auth) {
    redirect("/login?returnTo=/check-in");
  }

  const features = brand.config.features;
  const monthRaw = firstSearchParam(sp.month);
  const calendar = await getCheckInCalendar(auth.user.id, monthRaw);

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/check-in">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="space-y-2">
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            每日签到
          </h1>
          <GrowthSubNav active="check-in" features={features} />
        </div>
        <CheckInCalendarClient
          initial={calendar}
          checkinEnabled={features.checkin}
          repairEnabled={features.repair}
          tasksEnabled={features.tasks}
        />
      </main>
    </AppFrame>
  );
}
