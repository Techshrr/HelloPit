import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getOwnProfile } from "@/modules/account";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../SettingsNav";
import { ProfileSettingsClient } from "./ProfileSettingsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "个人资料设置" };

export default async function ProfileSettingsPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/settings/profile");
  }
  const profile = await getOwnProfile(auth.user.id);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/profile">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="profile" />
          <div className="min-w-0 flex-1">
            <ProfileSettingsClient initialProfile={profile} />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
