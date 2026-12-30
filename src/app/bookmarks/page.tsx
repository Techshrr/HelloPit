import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { listBookmarks } from "@/modules/wallet";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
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

  const page = parsePageParam(sp.page, 1);
  const data = await listBookmarks(auth.user.id, page, 20);
  const pagination = resolvePaginationState({
    page,
    pageSize: data.pageSize,
    total: data.total,
  });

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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              我的收藏
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              私有收藏列表，允许收藏自己的内容。不可见原帖将自动脱敏占位。
            </p>
          </div>
          {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
            <DualPagination
              page={pagination.page}
              totalPages={pagination.displayTotalPages}
              basePath="/bookmarks"
              variant="top"
            />
          ) : null}
        </div>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，收藏夹共有 ${pagination.total} 条记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/bookmarks", 1)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/bookmarks", pagination.totalPages)}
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
            <BookmarksClient key={page} initialItems={data.items} />
            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/bookmarks"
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
