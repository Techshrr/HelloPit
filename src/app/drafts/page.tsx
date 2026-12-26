import Link from "next/link";
import { redirect } from "next/navigation";
import { listMyDrafts } from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { DraftsClient } from "./DraftsClient";

export const dynamic = "force-dynamic";

export default async function DraftsPage() {
  const [brand, auth] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
  ]);

  if (!auth) {
    redirect("/login?returnTo=/drafts");
  }

  const drafts = await listMyDrafts(auth.user.id);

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/drafts">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              我的草稿箱
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              草稿仅保存在你的服务端账号下，不写入共享浏览器 localStorage，保留 30 天。
            </p>
          </div>
          <Link href="/me/posts" className="text-[13px] font-medium text-[var(--link)] hover:underline">
            我的稿件 →
          </Link>
        </div>

        <DraftsClient initialItems={drafts} />
      </main>
    </AppFrame>
  );
}
