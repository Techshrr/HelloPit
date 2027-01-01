import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { listOwnInvites } from "@/modules/account";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { SettingsNav } from "../SettingsNav";
import { InvitesSettingsClient } from "./InvitesSettingsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "我的邀请码" };

export default async function InvitesSettingsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [auth, brand, sp] = await Promise.all([
    getServerSession(),
    getPublicSiteBrand(),
    searchParams ?? Promise.resolve<Record<string, string | string[] | undefined>>({}),
  ]);
  if (!auth) {
    redirect("/login?returnTo=/settings/invites");
  }
  const page = parsePageParam(sp.page, 1);
  const invites = await listOwnInvites({ userId: auth.user.id, page, pageSize: 20 });
  const pagination = resolvePaginationState({
    page,
    pageSize: invites.pageSize,
    total: invites.total,
  });

  return (
    <AppFrame brand={brand} user={toHeaderUser(auth)} activePath="/settings/invites">
      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-4 py-8 md:px-6">
        <div className="flex flex-col gap-6 md:flex-row">
          <SettingsNav active="invites" />
          <div className="min-w-0 flex-1 space-y-4">
            {pagination.isOutOfRange ? (
              <div className="of-panel">
                <EmptyState
                  title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
                  description={`你请求的是第 ${pagination.page} 页，共有 ${pagination.total} 条邀请码记录。`}
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <Link
                        href={buildPaginationHref("/settings/invites", 1)}
                        className={buttonClasses({ variant: "primary", size: "sm" })}
                      >
                        返回第 1 页
                      </Link>
                      <Link
                        href={buildPaginationHref("/settings/invites", pagination.totalPages)}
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
                <InvitesSettingsClient key={page} items={invites.items} />
                {pagination.displayTotalPages > 1 ? (
                  <div className="of-panel overflow-hidden">
                    <DualPagination
                      page={pagination.page}
                      totalPages={pagination.displayTotalPages}
                      basePath="/settings/invites"
                      variant="bottom"
                      className="border-t-0"
                    />
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </main>
    </AppFrame>
  );
}
