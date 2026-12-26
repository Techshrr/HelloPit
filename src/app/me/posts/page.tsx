import Link from "next/link";
import { redirect } from "next/navigation";
import { listMyPosts, type MyPostStatusFilter } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { DualPagination } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { MyPostsClient } from "./MyPostsClient";

export const dynamic = "force-dynamic";

const ALLOWED_FILTERS = new Set<MyPostStatusFilter>([
  "published",
  "pending_review",
  "rejected",
  "hidden",
  "withdrawn",
  "pending_requests",
  "solved",
]);

export default async function MyPostsPage({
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
    redirect("/login?returnTo=/me/posts");
  }

  const rawStatus = Array.isArray(sp.status) ? sp.status[0] : sp.status;
  const status = rawStatus && ALLOWED_FILTERS.has(rawStatus as MyPostStatusFilter)
    ? (rawStatus as MyPostStatusFilter)
    : undefined;
  const rawPage = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const data = await listMyPosts(auth.user.id, { status, page, pageSize: 20 });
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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/me/posts">
      <main id="main-content" className="of-container max-w-[960px] py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              我的稿件
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              查看已发布、审核中、已退回及已解决的主题。
            </p>
          </div>
          <Link href="/drafts" className="text-[13px] font-medium text-[var(--link)] hover:underline">
            草稿箱 →
          </Link>
        </div>

        <MyPostsClient
          key={`${status ?? "all"}:${page}`}
          initialItems={data.items}
          activeStatus={status ?? ""}
        />

        {totalPages > 1 ? (
          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/me/posts"
            query={status ? { status } : undefined}
            variant="bottom"
          />
        ) : null}
      </main>
    </AppFrame>
  );
}
