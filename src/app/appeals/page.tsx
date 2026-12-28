import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listMyAppeals } from "@/modules/moderation";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { AppealsClient } from "@/ui/moderation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "我的申诉" };

export default async function AppealsPage() {
  const [auth, brand] = await Promise.all([getServerSession(), getPublicSiteBrand()]);
  if (!auth) {
    redirect("/login?returnTo=/appeals");
  }
  const result = await listMyAppeals({
    actor: {
      id: auth.user.id,
      role: auth.user.role,
      status: auth.user.status,
    },
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/appeals">
      <main id="main-content" className="mx-auto w-full max-w-[860px] px-4 py-8 md:px-6">
        <AppealsClient initialItems={result.items} />
      </main>
    </AppFrame>
  );
}
