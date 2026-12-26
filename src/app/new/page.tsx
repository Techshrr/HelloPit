import Link from "next/link";
import { redirect } from "next/navigation";
import { getCategoriesAndPopularTags, getDraftByContext } from "@/modules/community-read";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { NewTopicClient } from "./NewTopicClient";

export const dynamic = "force-dynamic";

export default async function NewTopicPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [brand, auth, sp, { categories, popularTags }] = await Promise.all([
    getPublicSiteBrand(),
    getServerSession(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
    getCategoriesAndPopularTags(),
  ]);

  if (!auth) {
    redirect("/login?returnTo=/new");
  }

  const initialDraft = await getDraftByContext(auth.user.id, "new-topic");
  const initialCategorySlug = Array.isArray(sp.category) ? sp.category[0] : sp.category;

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/new">
      <main id="main-content" className="of-container max-w-[980px] py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              发布新主题
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              正文与预览共用服务端安全渲染器；草稿仅保存在你的账号下（30 日过期）。
            </p>
          </div>
          <Link href="/drafts" className="text-[13px] font-medium text-[var(--link)] hover:underline">
            查看我的草稿 →
          </Link>
        </div>

        <div className="of-panel p-5 sm:p-6">
          {categories.length === 0 ? (
            <EmptyState
              title="暂无可用分类"
              description="请管理员先在后台创建并启用至少一个分类后再发布主题。"
            />
          ) : (
            <NewTopicClient
              categories={categories}
              initialCategorySlug={initialCategorySlug}
              popularTags={popularTags}
              initialDraft={initialDraft}
            />
          )}
        </div>
      </main>
    </AppFrame>
  );
}
