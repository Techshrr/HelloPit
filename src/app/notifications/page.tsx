import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { listNotifications } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { NotificationsClient } from "./NotificationsClient";

export const dynamic = "force-dynamic";

export default async function NotificationsPage({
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
    redirect("/login?returnTo=/notifications");
  }

  const unreadRaw = firstSearchParam(sp.unread);
  const unreadOnly = unreadRaw === "1" || unreadRaw === "true";
  const page = parsePageParam(sp.page, 1);

  const data = await listNotifications(auth.user.id, { page, pageSize: 20, unreadOnly });
  const pagination = resolvePaginationState({
    page,
    pageSize: data.pageSize,
    total: data.total,
  });
  const query = unreadOnly ? { unread: "1" } : undefined;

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/notifications">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              站内通知
            </h1>
            <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
              全部已读仅处理截至当前游标的消息，不会误清同时到达的新通知。
            </p>
          </div>
          <div className="flex items-center gap-3">
            {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <DualPagination
                page={pagination.page}
                totalPages={pagination.displayTotalPages}
                basePath="/notifications"
                query={query}
                variant="top"
              />
            ) : null}
            <Link
              href="/settings/notifications"
              className="text-[13px] font-medium text-[var(--link)] hover:underline"
            >
              邮件与通知偏好 →
            </Link>
          </div>
        </div>

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前筛选条件下共有 ${pagination.total} 条通知。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/notifications", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/notifications", pagination.totalPages, query)}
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
            <NotificationsClient
              key={`${unreadOnly ? "unread" : "all"}:${page}`}
              initialItems={data.items}
              initialUnreadCount={data.unreadCount}
              initialLatestId={data.latestId}
              unreadOnly={unreadOnly}
            />

            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/notifications"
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
