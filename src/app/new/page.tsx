import Link from "next/link";
import { redirect } from "next/navigation";
import { sanitizeReturnTo } from "@/lib/http/security";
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

  const rawCategory = Array.isArray(sp.category) ? sp.category[0] : sp.category;
  const requestedCategorySlug =
    typeof rawCategory === "string" && rawCategory.trim() ? rawCategory.trim().slice(0, 64) : undefined;
  const rawType = Array.isArray(sp.type) ? sp.type[0] : sp.type;
  const worksEnabled = Boolean(brand.config.features.works);
  const workSubmissionsEnabled = worksEnabled && Boolean(brand.config.features.workSubmissions);
  const workImageUploadEnabled = workSubmissionsEnabled && Boolean(brand.config.features.workImageUpload);
  const initialWorkMode = workSubmissionsEnabled && rawType === "work";

  if (!auth) {
    const query = new URLSearchParams();
    if (requestedCategorySlug) query.set("category", requestedCategorySlug);
    if (rawType === "work") query.set("type", "work");
    const rawTarget = query.size > 0 ? `/new?${query.toString()}` : "/new";
    const safeReturnTo = sanitizeReturnTo(rawTarget, "/new");
    redirect(`/login?returnTo=${encodeURIComponent(safeReturnTo)}`);
  }

  const initialDraft = await getDraftByContext(auth.user.id, "new-topic");
  const matchedRequestedCategory = requestedCategorySlug
    ? categories.find((c) => c.slug === requestedCategorySlug)
    : undefined;
  const unavailableCategorySlug =
    requestedCategorySlug && !matchedRequestedCategory ? requestedCategorySlug : undefined;

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/new">
      <main id="main-content" className="of-container max-w-[980px] py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              发布新主题
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              支持 Markdown 排版与代码块，草稿会自动保存在你的账号下（30 日过期）。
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
              initialCategorySlug={matchedRequestedCategory?.slug}
              unavailableCategorySlug={unavailableCategorySlug}
              popularTags={popularTags}
              initialDraft={initialDraft}
              workSubmissionsEnabled={workSubmissionsEnabled}
              workImageUploadEnabled={workImageUploadEnabled}
              initialWorkMode={initialWorkMode}
            />
          )}
        </div>
      </main>
    </AppFrame>
  );
}
