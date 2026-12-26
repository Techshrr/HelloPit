import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listUserTasks } from "@/modules/tasks";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { TasksClient } from "./TasksClient";

export const dynamic = "force-dynamic";

export default async function TasksPage({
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
    redirect("/login?returnTo=/tasks");
  }

  const typeRaw = Array.isArray(sp.type) ? sp.type[0] : sp.type;
  const typeFilter =
    typeRaw === "once" || typeRaw === "day" || typeRaw === "lifetime" || typeRaw === "claimed"
      ? typeRaw
      : undefined;

  const data = await listUserTasks(auth.user.id, { type: typeFilter, page: 1, pageSize: 50 });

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/tasks">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="space-y-2">
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            任务中心
          </h1>
          <GrowthSubNav active="tasks" />
        </div>
        <TasksClient key={typeFilter ?? "all"} initialItems={data.items} initialType={typeFilter} />
      </main>
    </AppFrame>
  );
}
