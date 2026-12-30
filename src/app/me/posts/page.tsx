import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { listMyPosts, type MyPostStatusFilter } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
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

  const rawStatus = firstSearchParam(sp.status);
  const status = rawStatus && ALLOWED_FILTERS.has(rawStatus as MyPostStatusFilter)
    ? (rawStatus as MyPostStatusFilter)
    : undefined;
  const page = parsePageParam(sp.page, 1);

  const data = await listMyPosts(auth.user.id, { status, page, pageSize: 20 });
  const pagination = resolvePaginationState({
    page,
    pageSize: data.pageSize,
    total: data.total,
  });
  const query = status ? { status } : undefined;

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
          <div className="flex items-center gap-3">
            {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <DualPagination
                page={pagination.page}
                totalPages={pagination.displayTotalPages}
                basePath="/me/posts"
                query={query}
                variant="top"
              />
            ) : null}
            <Link href="/drafts" className="text-[13px] font-medium text-[var(--link)] hover:underline">
              草稿箱 →
            </Link>
          </div>
        </div>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前筛选条件下共有 ${pagination.total} 篇稿件。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/me/posts", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/me/posts", pagination.totalPages, query)}
                    className={buttonClasses({ variant: "secondary", size: "sm" })}
                  >
                    前往末页（第 {pagination.totalPages} 页）
                  </Link>
                </div>
              }
            />
          </div>
        ) : (
          <>
            <MyPostsClient
              key={`${status ?? "all"}:${page}`}
              initialItems={data.items}
              activeStatus={status ?? ""}
            />

            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/me/posts"
                  query={query}
                  variant="bottom"
                  className="border-t-0"
                />
              </div>
            ) : null}
          </>
        )}
      </main>
    </AppFrame>
  );
}
