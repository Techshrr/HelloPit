import { redirect } from "next/navigation";
import { listBookmarks } from "@/modules/wallet";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { DualPagination } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { BookmarksClient } from "./BookmarksClient";

export const dynamic = "force-dynamic";

export default async function BookmarksPage({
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
    redirect("/login?returnTo=/bookmarks");
  }

  const rawPage = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const data = await listBookmarks(auth.user.id, page, 20);
  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/bookmarks">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div>
          <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
            我的收藏
          </h1>
          <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
            私有收藏列表，允许收藏自己的内容。不可见原帖将自动脱敏占位。
          </p>
        </div>

        <BookmarksClient initialItems={data.items} />

        {totalPages > 1 ? (
          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/bookmarks"
            variant="bottom"
          />
        ) : null}
      </main>
    </AppFrame>
  );
}
