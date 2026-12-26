import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { LinkIdentityClient } from "./LinkIdentityClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "确认绑定第三方账号",
};

export default async function LinkIdentityPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/auth/link");
  }

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/auth/link">
      <main id="main-content">
        <LinkIdentityClient currentUsername={auth.user.username} />
      </main>
    </AppFrame>
  );
}
