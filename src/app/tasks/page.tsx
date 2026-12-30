import Link from "next/link";
import { redirect } from "next/navigation";
import {
  buildPaginationHref,
  firstSearchParam,
  parsePageParam,
  resolvePaginationState,
} from "@/lib/pagination";
import { getServerSession, toHeaderUser } from "@/modules/account/server-auth";
import { listUserTaskHistoryReadOnly, listUserTasks } from "@/modules/tasks";
import { GrowthSubNav } from "@/ui/growth";
import { AppFrame } from "@/ui/layout/AppFrame";
import { buttonClasses, DualPagination, EmptyState } from "@/ui/primitives";
import { getPublicSiteBrand } from "@/ui/site-brand-data";
import { TasksClient } from "./TasksClient";

export const dynamic = "force-dynamic";

export default async function TasksPage({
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
    redirect("/login?returnTo=/tasks");
  }

  const features = brand.config.features;
  const typeRaw = firstSearchParam(sp.type);
  const typeFilter =
    typeRaw === "once" || typeRaw === "day" || typeRaw === "lifetime" || typeRaw === "claimed"
      ? typeRaw
      : undefined;
  const page = parsePageParam(sp.page, 1);

  const data = features.tasks
    ? await listUserTasks(auth.user.id, { type: typeFilter, page, pageSize: 20 })
    : await listUserTaskHistoryReadOnly(auth.user.id, { page, pageSize: 20 });

  const pagination = resolvePaginationState({
    page,
    pageSize: data.pageSize,
    total: data.total,
  });

  const query = features.tasks && typeFilter ? { type: typeFilter } : undefined;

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
    <AppFrame brand={brandProps} user={toHeaderUser(auth)} activePath="/tasks">
      <main id="main-content" className="of-container max-w-[920px] py-6 space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              任务中心
            </h1>
            {!pagination.isOutOfRange && pagination.displayTotalPages > 1 ? (
              <DualPagination
                page={pagination.page}
                totalPages={pagination.displayTotalPages}
                basePath="/tasks"
                query={query}
                variant="top"
              />
            ) : null}
          </div>
          <GrowthSubNav active="tasks" features={features} />
        </div>

        {!features.tasks ? (
          <div
            role="status"
            className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
          >
            任务中心当前已暂停，暂不派发或领取新任务；以下为你历史已完成的任务记录（只读查看）。
          </div>
        ) : null}

        {pagination.isOutOfRange ? (
          <div className="of-panel">
            <EmptyState
              title={`当前页超出范围（共 ${pagination.totalPages} 页）`}
              description={`你请求的是第 ${pagination.page} 页，当前条件下共有 ${pagination.total} 条任务记录。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Link
                    href={buildPaginationHref("/tasks", 1, query)}
                    className={buttonClasses({ variant: "primary", size: "sm" })}
                  >
                    返回第 1 页
                  </Link>
                  <Link
                    href={buildPaginationHref("/tasks", pagination.totalPages, query)}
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
            <TasksClient
              key={`${features.tasks ? (typeFilter ?? "all") : "paused"}:${page}`}
              initialItems={data.items}
              initialType={features.tasks ? typeFilter : "claimed"}
              readOnly={!features.tasks}
            />
            {pagination.displayTotalPages > 1 ? (
              <div className="of-panel overflow-hidden">
                <DualPagination
                  page={pagination.page}
                  totalPages={pagination.displayTotalPages}
                  basePath="/tasks"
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
