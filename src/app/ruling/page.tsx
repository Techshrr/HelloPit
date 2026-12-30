import type { Metadata } from "next";
import Link from "next/link";
import {
  buildPaginationHref,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listPublicRulings } from "@/modules/moderation";
import { AppFrame } from "@/ui/layout/AppFrame";
import { RulingsListView } from "@/ui/moderation";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "公开裁决日志" };

export default async function RulingsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [auth, brand, sp] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);

  const page = parsePageParam(sp.page, 1);
  const rulings = await listPublicRulings({ page, pageSize: 20 });
  const pagination = resolvePaginationState({
    page,
    pageSize: rulings.pageSize,
    total: rulings.total,
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/ruling">
      <main id="main-content" className="mx-auto w-full max-w-[860px] px-4 py-8 md:px-6 space-y-4">
        {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
          <div className="flex justify-end">
            <DualPagination
              page={pagination.page}
              totalPages={pagination.displayTotalPages}
              basePath="/ruling"
              variant="top"
            />
          </div>
        ) : null}

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，目前共有 ${pagination.total} 条公开裁决记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/ruling", 1)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/ruling", pagination.totalPages)}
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
            <RulingsListView items={rulings.items} />
            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/ruling"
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
