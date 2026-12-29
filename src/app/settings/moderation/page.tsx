import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listMyModerationAppointments } from "@/modules/moderators";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { ModerationSettingsClient } from "@/ui/moderation";
import { SettingsNav } from "../SettingsNav";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "版主任命与辖区" };

export default async function ModerationSettingsPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/settings/moderation");
  }
  const data = await listMyModerationAppointments(auth.user.id);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/moderation">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="moderation" />
          <div className="min-w-0 flex-1">
            <ModerationSettingsClient
              initialMfaEnabled={data.mfaEnabled}
              initialItems={data.items}
            />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
