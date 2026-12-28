import type { Metadata } from "next";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listPublicRulings } from "@/modules/moderation";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { RulingsListView } from "@/ui/moderation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "公开裁决日志" };

export default async function RulingsPage() {
  const [auth, brand, rulings] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
    listPublicRulings({ page: 1, pageSize: 30 }),
  ]);

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/ruling">
      <main id="main-content" className="mx-auto w-full max-w-[860px] px-4 py-8 md:px-6">
        <RulingsListView items={rulings.items} />
      </main>
    </AppFrame>
  );
}
