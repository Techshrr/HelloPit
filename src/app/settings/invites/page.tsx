import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { listOwnInvites } from "@/modules/account";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../SettingsNav";
import { InvitesSettingsClient } from "./InvitesSettingsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "我的邀请码" };

export default async function InvitesSettingsPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/settings/invites");
  }
  const invites = await listOwnInvites({ userId: auth.user.id });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/invites">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="invites" />
          <div className="min-w-0 flex-1">
            <InvitesSettingsClient items={invites.items} />
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
