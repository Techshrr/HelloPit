import Link from "next/link";
import { redirect } from "next/navigation";
import { listNotifications } from "@/modules/notifications";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { DualPagination } from "@/ui/primitives";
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

  const unreadRaw = Array.isArray(sp.unread) ? sp.unread[0] : sp.unread;
  const unreadOnly = unreadRaw === "1" || unreadRaw === "true";
  const rawPage = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const data = await listNotifications(auth.user.id, { page, pageSize: 20, unreadOnly });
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
          <Link
            href="/settings/notifications"
            className="text-[13px] font-medium text-[var(--link)] hover:underline"
          >
            邮件与通知偏好 →
          </Link>
        </div>

        <NotificationsClient
          key={`${unreadOnly ? "unread" : "all"}:${page}`}
          initialItems={data.items}
          initialUnreadCount={data.unreadCount}
          initialLatestId={data.latestId}
          unreadOnly={unreadOnly}
        />

        {totalPages > 1 ? (
          <DualPagination
            page={page}
            totalPages={totalPages}
            basePath="/notifications"
            query={unreadOnly ? { unread: "1" } : undefined}
            variant="bottom"
          />
        ) : null}
      </main>
    </AppFrame>
  );
}
